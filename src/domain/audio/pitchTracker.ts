/**
 * Трекер высоты: кадр детекции (PitchFrame) → нота (TrackedNote).
 *
 * Постановка: docs/POSTANOVKA.md §8.1 (свист → нота). Пороги и логика
 * сегментации перенесены из wavecode (`ui/src/domain/audio/micCapture.ts`:
 * `DEFAULT_TUNE` и `feed`), но с двумя отличиями:
 *
 *  1. Ноты не копятся в буфер, а отдаются по одной — приложение реагирует
 *     на ноту сразу, а не в конце записи.
 *  2. Сглаживание добавлено: медиана по MIDI (убирает выбросы детектора) и
 *     фильтр 1 € поверх неё (не «съедает» быстрые движения).
 *
 * Чистые функции: состояние возвращается наружу, время приходит аргументом
 * (мс аудио-часов сценария), ни Web API, ни `Date.now()`.
 */

import type { PitchFrame, TrackedNote } from '~/domain/audio/types';
import { DEFAULT_CLARITY_GATE } from '~/domain/audio/tune';
import { medianWindow as medianOfWindow } from '~/domain/util/median';
import { filterOneEuro, initialOneEuroState } from '~/domain/util/oneEuro';
import type { OneEuroConfig, OneEuroState } from '~/domain/util/oneEuro';

/** Пороги трекера высоты. */
export type PitchTrackerTune = {
  /** RMS ниже — тишина. */
  readonly silenceGate: number;
  /** clarity ниже — кадр не принят. */
  readonly clarityGate: number;
  readonly minHz: number;
  readonly maxHz: number;
  /** короче — нота считается шумом и не отдаётся. */
  readonly minNoteMs: number;
  /** допустимый разброс центов внутри ноты. */
  readonly noteVarianceCents: number;
  /** окно склейки соседних нот. */
  readonly noteMergeWindowMs: number;
  /** размер окна медианы по MIDI. */
  readonly medianWindow: number;
  /**
   * Частота среза фильтра 1 € в «быстром» пути, Гц.
   *
   * Основной путь гладят дважды: медиана по 5 кадрам и фильтр 1 € со срезом
   * 1.2 Гц. Вместе это больше 100 мс групповой задержки, а FR-01 требует
   * отклик быстрее 60 мс (p95). Быстрый путь сбрасывает медиану, поэтому
   * фильтр приходится делать жёстче: 5 Гц вместо 1.2.
   */
  readonly fastMinCutoffHz: number;
};

/**
 * Стартовые пороги — из wavecode (`micCapture.ts:DEFAULT_TUNE`), но диапазон
 * частот уже под свист (wavecode ловил голос: 200–3500 Гц).
 */
export const DEFAULT_PITCH_TUNE: PitchTrackerTune = {
  silenceGate: 0.012,
  clarityGate: DEFAULT_CLARITY_GATE,
  minHz: 150,
  maxHz: 2500,
  minNoteMs: 80,
  noteVarianceCents: 80,
  noteMergeWindowMs: 100,
  medianWindow: 5,
  fastMinCutoffHz: 5,
};

/** Накопленная нота: пока сигнал есть, она растёт. */
export type OpenPitchNote = {
  /** Опорная MIDI-нота (округление MIDI первого кадра) — от неё считаются центы. */
  readonly refMidi: number;
  readonly startMs: number;
  /** Метка последнего принятого кадра: конец сигнала, если нота «потерялась». */
  readonly lastSeenMs: number;
  readonly centsSum: number;
  readonly centsSqSum: number;
  readonly centsCount: number;
  /** Сигнал пропал: ждём решения — склеить ноту или закрыть. */
  readonly lost: boolean;
};

/** Состояние трекера. */
export type PitchTrackerState = {
  /** Открытая (или «подвешенная») нота. */
  readonly open: OpenPitchNote | null;
  /**
   * Очередь готовых нот. Одна нота отдаётся ровно одним вызовом
   * `feedPitchFrame`, поэтому очередь, а не один слот: если нота закрылась
   * в том же кадре, где отдавалась предыдущая, обе должны уцелеть.
   */
  readonly ready: readonly TrackedNote[];
  /** История MIDI для медианы. */
  readonly midiHistory: readonly number[];
  /** Состояние фильтра 1 € поверх медианы. */
  readonly euro: OneEuroState;
  /**
   * Состояние фильтра 1 € быстрого пути.
   *
   * Отдельное состояние: быстрый путь живёт параллельно основному и не
   * должен сбрасывать его (и наоборот) — иначе один из путей тянул бы за
   * собой другой.
   */
  readonly fastEuro: OneEuroState;
  /**
   * Последняя принятая быстрая высота, MIDI.
   *
   * Опора для подтверждения скачка: пока в окне две частоты (старая и новая),
   * MPM отвечает основным тоном СМЕСИ — у 440 и 660 Гц общий делитель 220 Гц,
   * и детектор правда слышит именно его. Без опоры такой ответ не отличить от
   * настоящей высоты, поэтому скачок больше 200 центов сначала только
   * запоминается кандидатом и применяется лишь после подтверждения.
   */
  readonly fastRefMidi: number | null;
  /**
   * Кандидат скачка: ждёт подтверждения следующим кадром.
   */
  readonly fastPendingMidi: number | null;
  /**
   * Порог минимальной длительности ноты из последней применённой настройки.
   * `closePitchNote` вызывается без настройки, поэтому порог обязан жить в
   * состоянии — иначе при нестандартной настройке принудительное закрытие
   * отбросило бы длинную ноту по умолчанию.
   */
  readonly minNoteMs: number;
};

export const initialPitchTrackerState = (): PitchTrackerState => ({
  open: null,
  ready: [],
  midiHistory: [],
  euro: initialOneEuroState(),
  fastEuro: initialOneEuroState(),
  fastRefMidi: null,
  fastPendingMidi: null,
  minNoteMs: DEFAULT_PITCH_TUNE.minNoteMs,
});

/** Результат обработки одного кадра. */
export type PitchUpdate = {
  readonly state: PitchTrackerState;
  /** Готовая к выдаче нота (закрылась в этом кадре) либо null. */
  readonly note: TrackedNote | null;
  /** Отфильтрованная высота в MIDI; null, если сигнала нет. */
  readonly smoothedMidi: number | null;
  /**
   * Высота для измерения вибрато; null, если сигнала нет.
   *
   * Это СЫРАЯ высота детектора: медиана и фильтр 1 € гасят ровно ту
   * модуляцию, которую мы и хотим измерить (на 5 Гц фильтр 1 € срезает
   * глубину вчетверо, медиана по 5 — наполовину при 30 Гц). Единственная
   * защита — выбросы детектора: кадр, ушедший от медианы больше чем на
   * октаву, заменяется медианой (ошибка на октаву иначе превратилась бы в
   * «вибрато» в сотни центов).
   */
  readonly vibratoMidi: number | null;
  /**
   * Быстрая оценка высоты; null, если сигнала нет.
   *
   * Для FR-01: «свист устойчивого тона задаёт высоту термен-голоса с
   * задержкой < 60 мс (p95)». Сглаженная высота для этого не годится —
   * медиана по 5 кадрам плюс фильтр 1 € со срезом 1.2 Гц дают больше 100 мс
   * групповой задержки. Здесь медианы нет, а фильтр жёстче, поэтому оценка
   * догоняет свист за десятки миллисекунд.
   *
   * Источник сигнала — тот же, что у вибрато (сырая высота детектора без
   * выбросов), но без медианы по истории.
   */
  readonly fastMidi: number | null;
};

/**
 * Порог расхождения сырой высоты и медианы, за которым кадр считается
 * выбросом детектора, цент.
 *
 * 600 цент — это больше любой правдоподобной модуляции и меньше типичной
 * ошибки детектора (прыжок на октаву — 1200 цент).
 */
const OUTLIER_CENTS = 600;

/** Точность округления центов: десятые доли. */
const CENTS_TENTHS = 10;

/** История MIDI хранится не длиннее медианного окна (плюс запас). */
const MIN_HISTORY = 16;

/** MIDI из частоты: A4 (440 Гц) = 69. */
const hzToMidiFloat = (hz: number): number => 69 + 12 * Math.log2(hz / 440);

const roundTenths = (value: number): number => Math.round(value * CENTS_TENTHS) / CENTS_TENTHS;

/** Сглаживание: медиана по MIDI убирает выбросы, 1 € не «съедает» прижимы. */
type Smoothing = {
  readonly history: readonly number[];
  readonly euro: OneEuroState;
};

/**
 * Настройки фильтра 1 € быстрого пути.
 *
 * Те же, что у основного пути (docs/POSTANOVKA.md §8.1), кроме частоты среза:
 * она задаётся настройкой трекера, потому что именно с ней связана задержка
 * отклика (FR-01).
 */
const FAST_ONE_EURO_BETA = 0.03;
const FAST_ONE_EURO_D_CUTOFF = 1.0;

const fastOneEuroConfig = (tune: PitchTrackerTune): OneEuroConfig => ({
  minCutoff: tune.fastMinCutoffHz,
  beta: FAST_ONE_EURO_BETA,
  dCutoff: FAST_ONE_EURO_D_CUTOFF,
});

const smoothMidi = (
  rawMidi: number,
  nowMs: number,
  smoothing: Smoothing,
  windowSize: number,
): { readonly value: number; readonly median: number; readonly next: Smoothing } => {
  const limit = windowSize > MIN_HISTORY ? windowSize : MIN_HISTORY;
  const history = [...smoothing.history, rawMidi];
  const trimmed = history.length > limit ? history.slice(history.length - limit) : history;
  const medianMidi = medianOfWindow(trimmed, windowSize);
  const filtered = filterOneEuro(medianMidi, nowMs, smoothing.euro);
  return { value: filtered.value, median: medianMidi, next: { history: trimmed, euro: filtered.state } };
};

/**
 * Погрешность у края диапазона, центы.
 *
 * Свист ровно на нижней границе (150 Гц) детектор меряет как 149.9993 Гц —
 * на доли цента ниже ворот, и кадр отвергается. Тогда индикатор мигает
 * между нотой и прочерком: высота есть, а показание то появляется, то нет.
 *
 * Пять центов — это полтора процента частоты у нижней границы: заметно
 * больше измеренной погрешности детектора (0.008 цента) и в двадцать раз
 * меньше полутона. Свист «на краю» остаётся принятым, а тон за пределами
 * диапазона — по-прежнему отвергнутым.
 */
const EDGE_TOLERANCE_CENTS = 5;

/** Множитель частоты для отклонения в центах. */
const centsFactor = (cents: number): number => Math.pow(2, cents / 1200);

/**
 * Кадр принимается, только если детектор дал частоту и сигнал её заслуживает.
 *
 * Это же предикат типа: после проверки `frame.hz` — число, а не `number | null`.
 */
const frameAccepted = (
  frame: PitchFrame,
  tune: PitchTrackerTune,
): frame is PitchFrame & { readonly hz: number } =>
  frame.hz !== null
  && Number.isFinite(frame.hz)
  && frame.clarity >= tune.clarityGate
  && frame.rms >= tune.silenceGate
  && frame.hz >= tune.minHz * centsFactor(-EDGE_TOLERANCE_CENTS)
  && frame.hz <= tune.maxHz * centsFactor(EDGE_TOLERANCE_CENTS);

/** Новая нота: опорная частота — округление MIDI первого кадра. */
const startNote = (midiValue: number, nowMs: number): OpenPitchNote => {
  const refMidi = Math.round(midiValue);
  const cents = (midiValue - refMidi) * 100;
  return {
    refMidi,
    startMs: nowMs,
    lastSeenMs: nowMs,
    centsSum: cents,
    centsSqSum: cents * cents,
    centsCount: 1,
    lost: false,
  };
};

/** Кадр продолжает ноту: копим центы и двигаем конец сигнала. */
const accumulate = (note: OpenPitchNote, midiValue: number, nowMs: number): OpenPitchNote => {
  const cents = (midiValue - note.refMidi) * 100;
  return {
    ...note,
    lastSeenMs: nowMs,
    lost: false,
    centsSum: note.centsSum + cents,
    centsSqSum: note.centsSqSum + cents * cents,
    centsCount: note.centsCount + 1,
  };
};

/**
 * Закрытие ноты.
 *
 * `endMs` — момент, когда сигнал закончился: для «потерянной» ноты это
 * последний принятый кадр (дальше был шум, а не звук), для живой — время
 * обнаружения изменения.
 *
 * Ноты короче `minNoteMs` не отдаются: это шум, а не нота.
 */
const closeNote = (
  note: OpenPitchNote,
  endMs: number,
  minNoteMs: number,
): TrackedNote | null => {
  const durationMs = endMs - note.startMs;
  if (durationMs < minNoteMs) return null;
  const count = note.centsCount > 0 ? note.centsCount : 1;
  const mean = note.centsSum / count;
  const variance = Math.max(0, note.centsSqSum / count - mean * mean);
  return {
    midi: note.refMidi,
    cents: roundTenths(mean),
    startMs: note.startMs,
    durationMs,
    vibratoCents: roundTenths(Math.sqrt(variance)),
  };
};

/**
 * Порог «подозрительного» скачка высоты, центов.
 *
 * Двести центов — это больше двух полутона. Ровный тон так не прыгает: такой
 * скачок на переходе между тонами означает, что детектор услышал основной тон
 * СМЕСИ (у 440 и 660 Гц общий делитель — 220 Гц, то есть минус октава), а
 * настоящий выброс детектора выглядит так же.
 */
const FAST_JUMP_CONFIRM_CENTS = 200;

/** Решение быстрого пути: какую высоту принять из сырого кадра. */
export type FastPitchDecision = {
  /** Высота, которую отдаём дальше (MIDI). */
  readonly value: number;
  /** Новая опора для следующего кадра. */
  readonly ref: number;
  /** Кандидат, ждущий подтверждения (MIDI) — null, если кандидата нет. */
  readonly pending: number | null;
  /**
   * Высота уехала дальше, чем фильтр 1 € успевает сгладить.
   *
   * Такой скачок — это новая устойчивая высота, а не дрожание: фильтр после
   * него надо начинать заново, иначе голос будет ползти к цели ещё кадр-два,
   * а FR-01 считает уже первый слышимый сдвиг.
   */
  readonly jumped: boolean;
};

/**
 * Быстрый путь: что принять из сырой высоты.
 *
 * В отличие от основного пути, медиана здесь не применяется: она сама по
 * себе съедает десятки миллисекунд (пока окно не наберётся новым тоном,
 * медиана держит прежнюю высоту), а FR-01 требует отклик быстрее 60 мс.
 *
 * Единственная защита — подтверждение скачка: скачок больше 200 центов
 * применяется не сразу, а на следующем кадре. Одиночный выброс детектора
 * (вернулся назад — значит, выброс) отбрасывается, а настоящий переход
 * подтверждается вторым кадром и применяется целиком. Если высота продолжает
 * уходить (глиссандо), применяется уже новое значение — движение важнее
 * промежуточной ступеньки.
 */
export const resolveFastPitch = (
  rawMidi: number,
  refMidi: number | null,
  pendingMidi: number | null,
): FastPitchDecision => {
  if (refMidi === null) {
    return { value: rawMidi, ref: rawMidi, pending: null, jumped: false };
  }

  const deltaCents = (rawMidi - refMidi) * 100;

  if (pendingMidi !== null) {
    // Скачок был подозрительным. Если высота вернулась к прежней — это был
    // выброс детектора, и мы его отбрасываем.
    if (Math.abs(deltaCents) <= FAST_JUMP_CONFIRM_CENTS) {
      return { value: refMidi, ref: refMidi, pending: null, jumped: false };
    }
    // Скачок подтверждён (или глиссандо ушло дальше): применяем текущую
    // высоту — она свежее, чем ступенька, которую мы держали.
    return { value: rawMidi, ref: rawMidi, pending: null, jumped: true };
  }

  if (Math.abs(deltaCents) > FAST_JUMP_CONFIRM_CENTS) {
    // Подозрительный скачок: держим прежнюю высоту, кандидата запоминаем.
    return { value: refMidi, ref: refMidi, pending: rawMidi, jumped: false };
  }

  return { value: rawMidi, ref: rawMidi, pending: null, jumped: false };
};

/**
 * Сборка ответа: готовая нота уходит из очереди (одна нота — один вызов),
 * всё состояние возвращается наружу.
 */
const buildUpdate = (parts: {
  readonly tune: PitchTrackerTune;
  readonly open: OpenPitchNote | null;
  readonly ready: readonly TrackedNote[];
  readonly smoothing: Smoothing;
  readonly fastEuro: OneEuroState;
  readonly fastRefMidi: number | null;
  readonly fastPendingMidi: number | null;
  readonly smoothedMidi: number | null;
  readonly vibratoMidi: number | null;
  readonly fastMidi: number | null;
}): PitchUpdate => {
  const head = parts.ready.length > 0 ? parts.ready[0] : undefined;
  const note = head ?? null;
  const rest = parts.ready.length > 1 ? parts.ready.slice(1) : [];
  return {
    state: {
      open: parts.open,
      ready: rest,
      midiHistory: parts.smoothing.history,
      euro: parts.smoothing.euro,
      fastEuro: parts.fastEuro,
      fastRefMidi: parts.fastRefMidi,
      fastPendingMidi: parts.fastPendingMidi,
      minNoteMs: parts.tune.minNoteMs,
    },
    note,
    smoothedMidi: parts.smoothedMidi,
    vibratoMidi: parts.vibratoMidi,
    fastMidi: parts.fastMidi,
  };
};

/**
 * Обработка одного кадра детекции высоты.
 *
 * Логика по кадру:
 *  - отвергнутый кадр (нет частоты, тишина, малая clarity, частота вне
 *    диапазона) не даёт высоты и не «убивает» накопленную ноту: он лишь
 *    помечает её потерянной — вдруг сигнал вернётся и нота склеится;
 *  - принятый кадр либо продолжает открытую ноту, либо (высота уехала
 *    дальше допуска или провал был длиннее окна склейки) закрывает её и
 *    открывает новую;
 *  - готовая нота отдаётся в `note` и уходит из состояния: одна нота — один
 *    вызов.
 */
export const feedPitchFrame = (
  frame: PitchFrame,
  state: PitchTrackerState,
  tune: PitchTrackerTune = DEFAULT_PITCH_TUNE,
): PitchUpdate => {
  const nowMs = frame.timestampMs;
  const open = state.open;
  const smoothing: Smoothing = { history: state.midiHistory, euro: state.euro };

  if (!frameAccepted(frame, tune)) {
    // Сигнала нет: нота «теряется», ждём решения о склейке.
    const lost = open === null ? null : { ...open, lost: true };
    return buildUpdate({
      tune,
      open: lost,
      ready: state.ready,
      smoothing,
      fastEuro: state.fastEuro,
      fastRefMidi: state.fastRefMidi,
      fastPendingMidi: state.fastPendingMidi,
      smoothedMidi: null,
      vibratoMidi: null,
      fastMidi: null,
    });
  }

  const rawMidi = hzToMidiFloat(frame.hz);
  const smoothed = smoothMidi(rawMidi, nowMs, smoothing, tune.medianWindow);

  // Высота для вибрато: сырая, но без выбросов детектора. Медиана здесь —
  // образец для сравнения, а не измерение: измерять по ней модуляцию нельзя,
  // она бы её погасила.
  const vibratoMidi = Math.abs(rawMidi - smoothed.median) * 100 <= OUTLIER_CENTS
    ? rawMidi
    : smoothed.median;

  // Расхождение с опорной высотой ноты — по той же исправленной сырой высоте,
  // по которой копятся центы. Сглаженная высота здесь не годится: медиана по
  // 5 кадрам и фильтр 1 € отстают от сигнала на кадры, поэтому после скачка
  // высоты старая нота ещё несколько кадров считалась бы «той же» — а копим мы
  // в неё сырую, и скачок попадал бы в копилку центов: ровный тон, прыгнувший
  // на полутон, отдавался бы как «+44 цента с вибрато 50 центов» (§8.5).
  const driftCents = open === null ? 0 : (vibratoMidi - open.refMidi) * 100;

  // Быстрый путь (FR-01): СЫРАЯ высота без медианы по истории.
  //
  // Медиана здесь не годится: пока окно не набралось новым тоном, медиана
  // держит прежнюю высоту, и скачок принимается на 2–3 кадра позже — ровно
  // те миллисекунды, которых не хватало до FR-01. Единственная защита от
  // сбоев детектора — подтверждение скачка следующим кадром (см.
  // `resolveFastPitch`).
  const fastDecision = resolveFastPitch(rawMidi, state.fastRefMidi, state.fastPendingMidi);
  // Фильтр настроен жёстче основного (5 Гц вместо 1.2), поэтому отклик
  // укладывается в 60 мс, о которых просит FR-01.
  const fastOf = (midi: number, state: OneEuroState): { readonly value: number; readonly state: OneEuroState } =>
    filterOneEuro(midi, nowMs, state, fastOneEuroConfig(tune));
  // Подтверждённый скачок — это новая устойчивая высота: фильтр после него
  // начинается заново, иначе голос полз бы к цели ещё кадр-два, а FR-01
  // считает уже первый слышимый сдвиг.
  const fastState = fastDecision.jumped ? initialOneEuroState() : state.fastEuro;

  let queue = state.ready;

  if (open !== null) {
    // Нота жива: копим центы, пока высота не уехала дальше допуска.
    // Допуск — `noteVarianceCents` от опорной высоты, меряемый по той же
    // высоте, по которой копятся центы: иначе решение «жить или умереть» и
    // само измерение смотрели бы на разные сигналы.
    // Нота «потерянная»: склеиваем, только если провал не длиннее окна.
    const continues = open.lost
      ? nowMs - open.lastSeenMs <= tune.noteMergeWindowMs
        && Math.abs(driftCents) <= tune.noteVarianceCents
      : Math.abs(driftCents) <= tune.noteVarianceCents;

    if (continues) {
      // Центы копим по СЫРОЙ высоте: сглаженная гасит модуляцию, и вибрато
      // ноты получилось бы вчетверо меньше настоящего (§8.5).
      const continued = accumulate(open, vibratoMidi, nowMs);
      const fast = fastOf(fastDecision.value, fastState);
      return buildUpdate({
        tune,
        open: continued,
        ready: queue,
        smoothing: smoothed.next,
        fastEuro: fast.state,
        fastRefMidi: fastDecision.ref,
        fastPendingMidi: fastDecision.pending,
        smoothedMidi: smoothed.value,
        vibratoMidi,
        fastMidi: fast.value,
      });
    }

    // Провал длиннее окна склейки (или высота уехала): прежняя нота закрыта.
    // У «потерянной» ноты конец сигнала — последний принятый кадр, дальше был
    // уже шум, а не звук.
    const closed = closeNote(open, open.lost ? open.lastSeenMs : nowMs, tune.minNoteMs);
    if (closed !== null) queue = [...queue, closed];
  }

  // Новая нота: сглаживание перезапускается, иначе медиана отдала бы
  // значения прошлой ноты и новая нота «унаследовала» бы чужую высоту.
  const fresh: Smoothing = { history: [], euro: initialOneEuroState() };
  const freshSmoothed = smoothMidi(rawMidi, nowMs, fresh, tune.medianWindow);
  const freshVibrato = Math.abs(rawMidi - freshSmoothed.median) * 100 <= OUTLIER_CENTS
    ? rawMidi
    : freshSmoothed.median;
  // Первый кадр ноты тоже копим по сырой высоте: иначе нота считалась бы
  // «смесью» сырой и сглаженной высоты, а разброс центов (вибрато) врал бы.
  const started = startNote(freshVibrato, nowMs);
  // Быстрый фильтр тоже начинается заново: новая нота не должна наследовать
  // высоту прошлой, иначе быстрый путь отставал бы от сглаженного.
  const fast = fastOf(fastDecision.value, fastState);
  return buildUpdate({
    tune,
    open: started,
    ready: queue,
    smoothing: freshSmoothed.next,
    fastEuro: fast.state,
    fastRefMidi: fastDecision.ref,
    fastPendingMidi: fastDecision.pending,
    smoothedMidi: freshSmoothed.value,
    vibratoMidi: freshVibrato,
    fastMidi: fast.value,
  });
};

/**
 * Принудительное закрытие открытой ноты (конец записи, остановка трека).
 *
 * Короткая нота отбрасывается, длинная переходит в «готовую» и будет
 * отдана следующим `feedPitchFrame`.
 */
export const closePitchNote = (state: PitchTrackerState, nowMs: number): PitchTrackerState => {
  const open = state.open;
  if (open === null) return state;
  const endMs = open.lost ? open.lastSeenMs : nowMs;
  const closed = closeNote(open, endMs, state.minNoteMs);
  return {
    ...state,
    open: null,
    ready: closed === null ? state.ready : [...state.ready, closed],
  };
};
