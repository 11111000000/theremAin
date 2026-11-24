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
import type { OneEuroState } from '~/domain/util/oneEuro';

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
  && frame.hz >= tune.minHz
  && frame.hz <= tune.maxHz;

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
 * Сборка ответа: готовая нота уходит из очереди (одна нота — один вызов),
 * всё состояние возвращается наружу.
 */
const buildUpdate = (
  tune: PitchTrackerTune,
  open: OpenPitchNote | null,
  ready: readonly TrackedNote[],
  smoothing: Smoothing,
  smoothedMidi: number | null,
  vibratoMidi: number | null,
): PitchUpdate => {
  const head = ready.length > 0 ? ready[0] : undefined;
  const note = head ?? null;
  const rest = ready.length > 1 ? ready.slice(1) : [];
  return {
    state: {
      open,
      ready: rest,
      midiHistory: smoothing.history,
      euro: smoothing.euro,
      minNoteMs: tune.minNoteMs,
    },
    note,
    smoothedMidi,
    vibratoMidi,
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
    return buildUpdate(tune, lost, state.ready, smoothing, null, null);
  }

  const rawMidi = hzToMidiFloat(frame.hz);
  const smoothed = smoothMidi(rawMidi, nowMs, smoothing, tune.medianWindow);
  const driftCents = (smoothed.value - (open === null ? rawMidi : open.refMidi)) * 100;

  // Высота для вибрато: сырая, но без выбросов детектора. Медиана здесь —
  // образец для сравнения, а не измерение: измерять по ней модуляцию нельзя,
  // она бы её погасила.
  const vibratoMidi = Math.abs(rawMidi - smoothed.median) * 100 <= OUTLIER_CENTS
    ? rawMidi
    : smoothed.median;

  let queue = state.ready;

  if (open !== null) {
    // Нота жива: копим центы, пока высота не уехала дальше допуска.
    // Нота «потерянная»: склеиваем, только если провал не длиннее окна.
    const continues = open.lost
      ? nowMs - open.lastSeenMs <= tune.noteMergeWindowMs
        && Math.abs(driftCents) <= tune.noteVarianceCents
      : Math.abs(driftCents) <= tune.noteVarianceCents;

    if (continues) {
      // Центы копим по СЫРОЙ высоте: сглаженная гасит модуляцию, и вибрато
      // ноты получилось бы вчетверо меньше настоящего (§8.5).
      const continued = accumulate(open, vibratoMidi, nowMs);
      return buildUpdate(tune, continued, queue, smoothed.next, smoothed.value, vibratoMidi);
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
  return buildUpdate(tune, started, queue, freshSmoothed.next, freshSmoothed.value, freshVibrato);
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
