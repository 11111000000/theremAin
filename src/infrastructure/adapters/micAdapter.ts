/**
 * Микрофонный адаптер: единственный источник «слуха» приложения.
 *
 * Что умеет адаптер
 * -----------------
 * Он НЕ знает, что делает музыкой. Он не знает ни про ноты, ни про параметры,
 * ни про сетку — он только измеряет и отдаёт каналы:
 *
 *   `mic.pitch`    — ось: высота звука (свист → MIDI → 0…1)
 *   `mic.level`    — ось: громкость
 *   `mic.centroid` — ось: «яркость» звука (низ ↔ верх спектра)
 *   `mic.breath`   — ось: доля шума и дыхания
 *   `mic.hit`      — триггер: удар (то, чем стучат по ритму)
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
 * НЕ отправляется: привязка молчит, и параметр плавно возвращается к
 * нейтрали. «Ноль» был бы ложью — микрофон не слышал высоту, он слышал шум.
 * Уровень и яркость, наоборот, отправляются всегда: тишина — это честный ноль.
 */

import { DEFAULT_ONSET_TUNE, feedOnsetFrame, initialOnsetDetectorState } from '~/domain/audio/onsetDetector';
import type { OnsetDetectorState, OnsetDetectorTune } from '~/domain/audio/onsetDetector';
import { estimateBreath, normalizeCentroid, normalizeLevel } from '~/domain/audio/features';
import { DEFAULT_PITCH_TUNE, closePitchNote, feedPitchFrame, initialPitchTrackerState } from '~/domain/audio/pitchTracker';
import type { PitchTrackerState, PitchTrackerTune } from '~/domain/audio/pitchTracker';
import type { LevelFrame } from '~/domain/audio/types';
import type {
  AdapterContext,
  AxisEvent,
  Capability,
  InputAdapter,
  InputEvent,
  TriggerEvent,
} from '~/domain/bus/types';
import { primeMicAudioContext } from '~/infrastructure/audio/micAudioContext';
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
};

/**
 * Сколько кадров уровня помнить для признака «дыхание».
 *
 * Признак считается по окну кадров, а не по одному: доля верхних частот
 * гуляет от кадра к кадру, и одиночный пик — это щелчок, а не вдох.
 */
const BREATH_HISTORY_FRAMES = 30;

/**
 * Перевод MIDI в шкалу 0…1.
 *
 * Границы берутся из настроек трекера (минимальная и максимальная частота),
 * а не из фиксированных MIDI-чисел: тогда «микрофон не слышит выше 2500 Гц»
 * и «высота не выходит за пределы шкалы» — одно и то же решение, а не два.
 */
export const pitchToUnit = (midi: number, tune: PitchTrackerTune): number => {
  const lowest = 69 + 12 * Math.log2(tune.minHz / 440);
  const highest = 69 + 12 * Math.log2(tune.maxHz / 440);
  if (!Number.isFinite(highest) || highest <= lowest) return 0;
  const unit = (midi - lowest) / (highest - lowest);
  return Math.min(Math.max(unit, 0), 1);
};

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

  const capabilities: readonly Capability[] = [
    { channel: 'mic.pitch', label: 'Высота звука', kind: 'axis', range: { min: 0, max: 1 } },
    { channel: 'mic.level', label: 'Громкость', kind: 'axis', range: { min: 0, max: 1 } },
    { channel: 'mic.centroid', label: 'Яркость звука', kind: 'axis', range: { min: 0, max: 1 } },
    { channel: 'mic.breath', label: 'Дыхание и шум', kind: 'axis', range: { min: 0, max: 1 } },
    { channel: 'mic.hit', label: 'Удар', kind: 'trigger' },
  ];

  let context: AdapterContext | null = null;
  let capture: MicCaptureHandle | null = null;
  let pitchState: PitchTrackerState = initialPitchTrackerState();
  let onsetState: OnsetDetectorState = initialOnsetDetectorState();
  let levelHistory: LevelFrame[] = [];
  const listeners: ((event: InputEvent) => void)[] = [];

  /**
   * Отправить событие.
   *
   * Событие уходит и в `ctx.emit` (главный путь: приложение → шина), и
   * подписчикам `onEvent` (дополнительный канал для тестов и независимых
   * слушателей). Подписываться на оба канала для одного адаптера нельзя —
   * событие придёт дважды.
   */
  const emit = (event: InputEvent): void => {
    context?.emit(event);
    for (const listener of listeners) {
      listener(event);
    }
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
   * Обработать очередной кадр захвата.
   *
   * Один кадр — три разных измерения: высота (из воркера), уровень (считается
   * на главном потоке) и удар (событие, а не значение).
   */
  const handleSample = (pitch: { readonly hz: number | null; readonly clarity: number; readonly rms: number; readonly timestampMs: number } | null, level: LevelFrame): void => {
    levelHistory = [...levelHistory, level].slice(-BREATH_HISTORY_FRAMES);

    // Уровень и яркость — измерения, они есть всегда, даже в тишине.
    emitAxis(
      'mic.level',
      normalizeLevel(level.rms),
      level.timestampMs,
      1,
    );
    emitAxis(
      'mic.centroid',
      normalizeCentroid(level.centroidHz, onsetTune.centroidLowHz, onsetTune.centroidHighHz),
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
    if (onsetUpdate.onset !== null) {
      emitTrigger(
        'mic.hit',
        onsetUpdate.onset.strength,
        onsetUpdate.onset.atMs,
        onsetUpdate.onset.kind,
      );
    }

    // Высота: только когда трекер её выдал. Молчание — это «нет высоты»,
    // а не «нулевая высота».
    if (pitch !== null) {
      const pitchUpdate = feedPitchFrame(pitch, pitchState, pitchTune);
      pitchState = pitchUpdate.state;
      if (pitchUpdate.smoothedMidi !== null) {
        emitAxis(
          'mic.pitch',
          pitchToUnit(pitchUpdate.smoothedMidi, pitchTune),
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
  };

  return {
    id: sourceId,
    title: 'Микрофон',
    capabilities,

    start: async (ctx: AdapterContext): Promise<void> => {
      context = ctx;

      // Синхронно, до первого await: контекст должен быть создан и запущен
      // внутри жеста пользователя, иначе на iOS он останется suspended.
      primeMicAudioContext();

      const granted = await ctx.requestPermission();
      if (!granted) {
        ctx.log('Микрофон: доступ не выдан — источник выключен');
        return;
      }

      try {
        capture = await startMicCapture({
          onSample: (sample) => {
            handleSample(sample.pitch, sample.level);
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
      // Ноту закрываем явно: пока звучал, она могла не успеть «дозреть» до
      // конца — иначе последняя нота потерялась бы молча.
      pitchState = closePitchNote(pitchState, context?.nowMs() ?? 0);
      stopCapture();
    },

    onEvent: (cb: (event: InputEvent) => void): void => {
      listeners.push(cb);
    },
  };
};
