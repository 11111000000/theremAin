/**
 * Микрофонный адаптер: единственный источник «слуха» приложения.
 *
 * Что умеет адаптер
 * -----------------
 * Он НЕ знает, что делает музыкой. Он не знает ни про ноты, ни про параметры,
 * ни про сетку — он только измеряет и отдаёт каналы:
 *
 *   `mic.pitch`       — ось: высота звука (свист → MIDI → 0…1)
 *   `mic.pitchFast`   — ось: та же высота, но без медианы — для отклика
 *                       голоса (FR-01: задержка меньше 60 мс)
 *   `mic.level`       — ось: громкость
 *   `mic.centroid`    — ось: «яркость» звука (низ ↔ верх спектра)
 *   `mic.breath`      — ось: доля шума и дыхания
 *   `mic.vibrato`     — ось: глубина вибрато (0…100 центов → 0…1)
 *   `mic.vibratoRate` — ось: частота вибрато (0…12 Гц → 0…1)
 *   `mic.hit`         — триггер: удар (то, чем стучат по ритму)
 *   `mic.note`        — нота: замеренная высота с длительностью
 *
 * Что с этими каналами делать — решают привязки (`~/domain/binding`), а не этот
 * файл. Сменить «микрофон ведёт высоту» на «камера ведёт высоту» — значит
 * поменять привязку, а не код.
 *
 * Порядок запуска
 * ---------------
 * `start()` сначала СИНХРОННО готовит аудио-контекст и только потом спрашивает
 * разрешение. Это не формальность: iOS (и Chrome для iOS) не даёт запустить
 * `AudioContext` вне жеста пользователя. Если создать контекст после
 * `await getUserMedia()`, он навсегда останется `suspended` — приложение будет
 * слушать тишину и не покажет ни одной ошибки.
 *
 * Про молчание
 * ------------
 * Если в кадре нет высоты (шум, тишина, потеря трекинга), событие `mic.pitch`
 * отправляется с уверенностью 0: значения нет, и сказать об этом нужно
 * явно — иначе индикатор навсегда показывал бы последнюю услышанную ноту.
 * Привязка по такому событию молчит (приложение не двигает параметры по
 * значению, в которое адаптер не верит), а «ноль» в значении был бы ложью:
 * микрофон не слышал высоту, он слышал шум.
 * Уровень и яркость, наоборот, отправляются всегда: тишина — это честный ноль.
 *
 * Про двойную доставку
 * --------------------
 * Событие уходит ОДИН раз — через `ctx.emit`. Второго канала (подписок на
 * события адаптера) нет намеренно: когда событие отдавалось и в шину, и
 * подписчикам, один и тот же удар доезжал до приложения дважды, и привязка
 * применяла его дважды.
 */

import {
  DEFAULT_ONSET_TUNE,
  feedOnsetFrame,
  initialOnsetDetectorState,
  noteSelfSound,
} from '~/domain/audio/onsetDetector';
import type { OnsetDetectorState, OnsetDetectorTune } from '~/domain/audio/onsetDetector';
import {
  BREATH_HISTORY_MAX_FRAMES,
  estimateBreath,
  estimateVibrato,
  normalizeCentroid,
  normalizeLevel,
} from '~/domain/audio/features';
import type { VibratoSample } from '~/domain/audio/features';
import { midiScaleFromHz, midiToUnit } from '~/domain/audio/noteMath';
import { DEFAULT_PITCH_TUNE, closePitchNote, feedPitchFrame, initialPitchTrackerState } from '~/domain/audio/pitchTracker';
import type { PitchTrackerState, PitchTrackerTune } from '~/domain/audio/pitchTracker';
import { snapMidi } from '~/domain/audio/scale';
import type { ScaleSetting } from '~/domain/audio/scale';
import type { LevelFrame, TrackedNote } from '~/domain/audio/types';
import type {
  AdapterContext,
  AxisEvent,
  Capability,
  InputAdapter,
  InputEvent,
  NoteEvent,
  SelfSound,
  TriggerEvent,
} from '~/domain/bus/types';
import { discardPrimedMicAudioContext, primeMicAudioContext } from '~/infrastructure/audio/micAudioContext';
import { startMicCapture } from '~/infrastructure/audio/capture';
import type { MicCaptureHandle } from '~/infrastructure/audio/capture';

/** Настройки адаптера. */
export type MicAdapterOptions = {
  /** Идентификатор источника на шине. */
  readonly sourceId?: string;
  /** Настройки трекера высоты. */
  readonly pitchTune?: PitchTrackerTune;
  /** Настройки детектора ударов. */
  readonly onsetTune?: OnsetDetectorTune;
  /**
   * Живой лад: адаптер читает настройку на каждом кадре высоты, поэтому
   * переключение в интерфейсе действует сразу — без пересоздания адаптера
   * и перезапуска микрофона. Без холдера — «свободно».
   */
  readonly scaleHolder?: { readonly get: () => ScaleSetting };
};

/**
 * Глубина вибрато, центы, соответствующая единице шкалы.
 *
 * 100 центов — примерно полу тон: глубже вибрато не воспринимается как
 * вибрато, а мельче — не слышно.
 */
const VIBRATO_DEPTH_CENTS_FULL_SCALE = 100;

/**
 * Частота вибрато, Гц, соответствующая единице шкалы.
 *
 * 12 Гц — верхняя граница банка параметров (`voice.vibratoRate`, docs/INPUT-BUS.md
 * §4): шкала оси и шкала параметра должны совпадать, иначе привязка
 * «прикрутит» частоту к потолку.
 */
const VIBRATO_RATE_HZ_FULL_SCALE = 12;

/**
 * Окно истории вибрато, мс.
 *
 * Вибрато — 3…8 Гц, то есть период 125…330 мс; окно в секунду даёт 3…8
 * полных колебаний: хватает и для глубины, и для частоты.
 */
const VIBRATO_WINDOW_MS = 1000;

/**
 * Потолок истории вибрато, кадры.
 *
 * Страховка от редкого опроса: при 10 кадрах в секунду окно в секунду — это
 * 10 замеров, а при 120 — 120; верхняя граница не даёт истории расти
 * бесконечно.
 */
const VIBRATO_MAX_FRAMES = 128;

/**
 * Нижняя граница шкалы тембра, Гц.
 *
 * Это НЕ пороги классификации удара (`centroidLowHz`/`centroidHighHz` в
 * `DEFAULT_ONSET_TUNE` — там отвечают за «kick или hat»). Пороги удара живут
 * в своём вопросе: ниже 200 Гц центроид считается низким ударом, но тембром
 * он не «полностью тёмный» — ось «яркость» должна покрывать весь спектр,
 * который слышит микрофон, иначе полезный ход регулятора упирался бы в
 * треть шкалы.
 *
 * 150 Гц — самый низкий свист, который приложение вообще слышит (§8.1
 * постановки, `minHz`).
 */
const CENTROID_AXIS_LOW_HZ = 150;

/**
 * Верхняя граница шкалы тембра, Гц.
 *
 * 8 кГц — верх шумовой полосы (выше 4 кГц уже «дыхание», §8.5), а не потолок
 * анализатора: всё, что ярче, сливается в 1.
 */
const CENTROID_AXIS_HIGH_HZ = 8000;

/**
 * Перевод MIDI в шкалу 0…1.
 *
 * Границы берутся из настроек трекера (минимальная и максимальная частота),
 * а не из фиксированных MIDI-чисел: тогда «микрофон не слышит выше 2500 Гц»
 * и «высота не выходит за пределы шкалы» — одно и то же решение, а не два.
 *
 * Формула живёт в домене (`noteMath`): обратный перевод нужен индикатору,
 * и две копии одной формулы разошлись бы на полутон.
 */
export const pitchToUnit = (midi: number, tune: PitchTrackerTune): number => {
  const scale = midiScaleFromHz(tune.minHz, tune.maxHz);
  return midiToUnit(midi, scale.min, scale.max);
};

const clamp01 = (value: number): number => (value < 0 ? 0 : value > 1 ? 1 : value);

/**
 * Создать микрофонный адаптер.
 *
 * Адаптер ничего не запускает при создании: камера и микрофон по умолчанию
 * выключены, разрешение спрашивается только по действию пользователя.
 */
export const createMicAdapter = (options?: MicAdapterOptions): InputAdapter => {
  const sourceId = options?.sourceId ?? 'mic';
  const pitchTune = options?.pitchTune ?? DEFAULT_PITCH_TUNE;
  const onsetTune = options?.onsetTune ?? DEFAULT_ONSET_TUNE;
  // Шкала оси высоты: те же границы, что у трекера, поэтому «0 на оси» и
  // «самая низкая слышимая нота» — одно и то же.
  const pitchScale = midiScaleFromHz(pitchTune.minHz, pitchTune.maxHz);

  const capabilities: readonly Capability[] = [
    {
      channel: 'mic.pitch',
      label: 'Высота звука',
      kind: 'axis',
      range: { min: 0, max: 1 },
      // Шкала высоты в MIDI: индикатор переводит значение оси обратно в
      // ноту, и без объявленной шкалы он не знал бы, что показывать.
      scale: { kind: 'midi', min: pitchScale.min, max: pitchScale.max },
    },
    // Быстрая высота — отдельный канал, а не замена `mic.pitch`: индикатор
    // ноты хочет ровную высоту, а голос — отклик (FR-01). Смешивать их в
    // одной оси нельзя: у них разные требования к задержке.
    //
    // Шкалы у него нет: шкала — это «как читать значение оси», а читать её
    // должен индикатор, и индикатор смотрит на сглаженную высоту. Объявив
    // шкалу и быстрой оси, мы заставили бы индикатор показывать дрожащую
    // высоту — ровно то, чего он не должен делать.
    {
      channel: 'mic.pitchFast',
      label: 'Высота звука (быстро)',
      kind: 'axis',
      range: { min: 0, max: 1 },
    },
    { channel: 'mic.level', label: 'Громкость', kind: 'axis', range: { min: 0, max: 1 } },
    // Шумомер: фон комнаты — ось, потому что это измерение, а не событие.
    // Калибровка и подсказки новичку («в комнате шумно») читают его.
    { channel: 'mic.noise', label: 'Фон комнаты', kind: 'axis', range: { min: 0, max: 1 } },
    { channel: 'mic.centroid', label: 'Яркость звука', kind: 'axis', range: { min: 0, max: 1 } },
    { channel: 'mic.breath', label: 'Дыхание и шум', kind: 'axis', range: { min: 0, max: 1 } },
    { channel: 'mic.vibrato', label: 'Глубина вибрато', kind: 'axis', range: { min: 0, max: 1 } },
    { channel: 'mic.vibratoRate', label: 'Частота вибрато', kind: 'axis', range: { min: 0, max: 1 } },
    { channel: 'mic.hit', label: 'Удар', kind: 'trigger' },
    // Нота — не ось: у неё есть начало и конец, а не только значение. В шине
    // это отдельный вид события (`kind: 'note'`), но в описании канала для
    // редактора привязок ближайший род — дискретный.
    { channel: 'mic.note', label: 'Нота', kind: 'trigger' },
  ];

  let context: AdapterContext | null = null;
  let capture: MicCaptureHandle | null = null;
  let pitchState: PitchTrackerState = initialPitchTrackerState();
  let onsetState: OnsetDetectorState = initialOnsetDetectorState();
  let levelHistory: LevelFrame[] = [];
  let vibratoHistory: VibratoSample[] = [];
  /** Адаптер остановлен: поздние кадры не должны попадать на шину. */
  let stopped = false;

  /**
   * Отправить событие.
   *
   * Единственный канал наружу — `ctx.emit`. Подписок на события адаптера нет:
   * два канала означали бы двойное применение события.
   */
  const emit = (event: InputEvent): void => {
    context?.emit(event);
  };

  const emitAxis = (
    channel: string,
    value: number,
    tsMs: number,
    confidence: number,
  ): void => {
    const event: AxisEvent = {
      kind: 'axis',
      source: sourceId,
      channel,
      value,
      tsMs,
      confidence,
    };
    emit(event);
  };

  const emitTrigger = (channel: string, strength: number, tsMs: number, label: string): void => {
    const event: TriggerEvent = {
      kind: 'trigger',
      source: sourceId,
      channel,
      tsMs,
      strength,
      label,
    };
    emit(event);
  };

  /**
   * Сообщить, что высоты нет.
   *
 * Ось высоты — единственная, у которой «нет значения» — это событие, а не
   * просто отсутствие события: без него индикатор навсегда показывал бы
   * последнюю сыгранную ноту. Значение при этом не значит ничего, поэтому
   * уверенность 0 — так читает контракт оси («при потере трекинга → 0»),
   * и приложение по ней не двигает параметры.
   */
  const emitNoPitch = (tsMs: number): void => {
    emitAxis('mic.pitch', 0, tsMs, 0);
  };

  /**
   * Отдать замеренную ноту.
   *
   * `tsMs` — момент ОКОНЧАНИЯ ноты: событие описывает прозвучавшее целиком,
   * и привязка к сетке должна знать, когда звук закончился, а не когда он
   * начался.
   */
  /**
   * Привязать ноту к ладу.
   *
   * Центы пересчитываются относительно ПРИЛИПШЕЙ ноты: иначе после прилипа
   * индикатор показывал бы отклонение от прежней, несуществующей ноты.
   * Вибрато остаётся сырым — прилипание не отменяет выразительность.
   */
  const snapNote = (midi: number, cents: number): { readonly midi: number; readonly cents: number } => {
    const scale = options?.scaleHolder?.get();
    if (scale === undefined) return { midi, cents };
    const snapped = snapMidi(midi, scale);
    return { midi: snapped, cents: cents + (midi - snapped) * 100 };
  };

  const emitNote = (note: TrackedNote): void => {
    const snapped = snapNote(note.midi, note.cents);
    const event: NoteEvent = {
      kind: 'note',
      source: sourceId,
      channel: 'mic.note',
      tsMs: note.startMs + note.durationMs,
      midi: snapped.midi,
      cents: snapped.cents,
      startMs: note.startMs,
      durationMs: note.durationMs,
      vibratoCents: note.vibratoCents,
    };
    emit(event);
  };

  /**
   * Обработать кадр уровня.
   *
   * Уровень, яркость, дыхание и удары идут своим кадром браузера: им нужна
   * ровная частота, а не минимальная задержка — удар длится десятки
   * миллисекунд, и промедление на кадр тут ничего не решает.
   */
  const handleLevel = (level: LevelFrame): void => {
    // Кадр, пришедший после остановки, на шину не идёт: источник выключен,
    // и его измерения больше не принадлежат приложению.
    if (stopped) return;

    levelHistory = [...levelHistory, level].slice(-BREATH_HISTORY_MAX_FRAMES);

    // Уровень и яркость — измерения, они есть всегда, даже в тишине.
    emitAxis(
      'mic.level',
      normalizeLevel(level.rms),
      level.timestampMs,
      1,
    );
    emitAxis(
      'mic.centroid',
      normalizeCentroid(level.centroidHz, CENTROID_AXIS_LOW_HZ, CENTROID_AXIS_HIGH_HZ),
      level.timestampMs,
      1,
    );
    emitAxis(
      'mic.breath',
      estimateBreath(levelHistory),
      level.timestampMs,
      1,
    );

    // Удар: детектор смотрит на уровень, а не на высоту.
    const onsetUpdate = feedOnsetFrame(level, onsetState, onsetTune);
    onsetState = onsetUpdate.state;
    const floorDb = onsetState.noiseFloorDb;
    if (floorDb !== null && Number.isFinite(floorDb)) {
      emitAxis(
        'mic.noise',
        normalizeLevel(10 ** (floorDb / 20)),
        level.timestampMs,
        1,
      );
    } else {
      // Фон ещё не оценён: значения нет — уверенность 0, а не ноль шкалы.
      emitAxis('mic.noise', 0, level.timestampMs, 0);
    }
    if (onsetUpdate.onset !== null) {
      emitTrigger(
        'mic.hit',
        onsetUpdate.onset.strength,
        onsetUpdate.onset.atMs,
        onsetUpdate.onset.kind,
      );
    }
  };

  /**
   * Обработать кадр высоты из воркера.
   *
   * Кадр приходит сразу, без ожидания следующего кадра браузера: задержка
   * высоты — это FR-01, и ждать тут нечего.
   */
  const handlePitch = (pitch: { readonly hz: number | null; readonly clarity: number; readonly rms: number; readonly timestampMs: number }): void => {
    // Кадр, пришедший после остановки, на шину не идёт: источник выключен,
    // и его измерения больше не принадлежат приложению.
    if (stopped) return;

    // Высота: только когда трекер её выдал. Молчание — это «нет высоты»,
    // а не «нулевая высота».
    if (pitch.hz === null) {
      // Кадра высоты не было вовсе: сигнала нет. Индикатору это надо
      // сказать, иначе он продолжит показывать последнюю ноту.
      emitNoPitch(pitch.timestampMs);
    } else {
      const pitchUpdate = feedPitchFrame(pitch, pitchState, pitchTune);
      pitchState = pitchUpdate.state;

      // Готовая нота: трекер её закрыл — отдаём на шину. Закрытие ноты означает
      // скачок высоты (октава) или обрыв сигнала, и история вибрато с этого
      // момента чужая: считать скачок модуляцией нельзя.
      if (pitchUpdate.note !== null) {
        emitNote(pitchUpdate.note);
        vibratoHistory = [];
      }

      if (pitchUpdate.smoothedMidi !== null) {
        const smoothed = snapNote(pitchUpdate.smoothedMidi, 0);
        emitAxis(
          'mic.pitch',
          pitchToUnit(smoothed.midi, pitchTune),
          pitch.timestampMs,
          pitch.clarity,
        );
      } else {
        // Кадр отвергнут трекером (тишина, шум, частота вне диапазона):
        // высоты нет — сообщаем об этом явно.
        emitNoPitch(pitch.timestampMs);
      }

      // Быстрая высота: та же шкала, но без медианы по истории, поэтому она
      // догоняет свист за десятки миллисекунд (FR-01). Голос привязывают к
      // ней, индикатор ноты — к сглаженной.
      if (pitchUpdate.fastMidi !== null) {
        const fast = snapNote(pitchUpdate.fastMidi, 0);
        emitAxis(
          'mic.pitchFast',
          pitchToUnit(fast.midi, pitchTune),
          pitch.timestampMs,
          pitch.clarity,
        );
      }

      // Вибрато меряется по сырой высоте: медиана и фильтр 1 € гасят ровно ту
      // модуляцию, которую мы и хотим измерить (на 5 Гц фильтр 1 € срезает
      // глубину вчетверо, медиана по 5 — наполовину при 30 Гц). Выбросы
      // детектора при этом отсекаются (см. pitchTracker).
      if (pitchUpdate.vibratoMidi !== null) {
        vibratoHistory = [
          ...vibratoHistory,
          { midi: pitchUpdate.vibratoMidi, atMs: pitch.timestampMs },
        ]
          .filter((sample) => sample.atMs >= pitch.timestampMs - VIBRATO_WINDOW_MS)
          .slice(-VIBRATO_MAX_FRAMES);
        const vibrato = estimateVibrato(vibratoHistory);
        emitAxis(
          'mic.vibrato',
          clamp01(vibrato.depthCents / VIBRATO_DEPTH_CENTS_FULL_SCALE),
          pitch.timestampMs,
          pitch.clarity,
        );
        emitAxis(
          'mic.vibratoRate',
          clamp01(vibrato.rateHz / VIBRATO_RATE_HZ_FULL_SCALE),
          pitch.timestampMs,
          pitch.clarity,
        );
      }
    }
  };

  const stopCapture = (): void => {
    capture?.stop();
    capture = null;
    pitchState = initialPitchTrackerState();
    onsetState = initialOnsetDetectorState();
    levelHistory = [];
    vibratoHistory = [];
  };

  return {
    id: sourceId,
    title: 'Микрофон',
    capabilities,

    /**
     * Звук приложения: микрофон услышал нашу игру — в ритм она не идёт.
     *
     * Метки времени — в часах микрофонного контекста: именно по ним
     * приходят кадры захвата, и только с ними можно сверять.
     */
    markSelfSound: (sound: SelfSound): void => {
      onsetState = noteSelfSound(onsetState, sound);
    },

    /** Время микрофонного контекста — для перевода между часами. */
    clockNowMs: (): number => capture?.nowMs() ?? 0,

    start: async (ctx: AdapterContext): Promise<void> => {
      stopped = false;
      context = ctx;

      // Синхронно, до первого await: контекст должен быть создан и запущен
      // внутри жеста пользователя, иначе на iOS он останется suspended.
      primeMicAudioContext();

      const granted = await ctx.requestPermission();
      if (!granted) {
        // Контекст создали, а звук так и не забрали: закрываем, чтобы не
        // держать живой аудио-граф после отказа.
        discardPrimedMicAudioContext();
        ctx.log('Микрофон: доступ не выдан — источник выключен');
        return;
      }
      if (stopped) {
        // Пока ждали разрешения, адаптер остановили: контекст никто не
        // заберёт — закрываем.
        discardPrimedMicAudioContext();
        return;
      }

      try {
        capture = await startMicCapture({
          // Порог clarity — тот же, что и в трекере: иначе воркер отбросит
          // кадр, который трекер потом принял бы (или наоборот).
          clarityThreshold: pitchTune.clarityGate,
          onLevel: (level) => {
            handleLevel(level);
          },
          onPitch: (pitch) => {
            handlePitch(pitch);
          },
          onError: (message) => {
            ctx.log(`Микрофон: ${message}`);
          },
        });
      } catch (err) {
        capture = null;
        ctx.log(`Микрофон: не удалось запустить захват — ${err instanceof Error ? err.message : String(err)}`);
      }
    },

    stop: (): void => {
      if (stopped) return;
      // Ноту закрываем явно: пока звучал, она могла не успеть «дозреть» до
      // конца — иначе последняя нота потерялась бы молча.
      pitchState = closePitchNote(pitchState, context?.nowMs() ?? 0);
      // Отдаём ноту ДО сброса состояния трекера: `stopCapture` обнуляет
      // трекер, и нота пропала бы вместе с ним.
      for (const note of pitchState.ready) {
        emitNote(note);
      }
      stopped = true;
      context = null;
      stopCapture();
    },
  };
};
