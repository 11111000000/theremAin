/**
 * Запись данных рук: кольцевой журнал того, что видит система.
 *
 * Зачем: наладить инструмент «по ощущениям» нельзя — нужен журнал кадров
 * (высота правой руки = нота, качание пальца = бенд, раскрытость левой =
 * громкость аккордов, итоговая нота), который игрок скачивает и
 * присылает на разбор. По журналу видно ЧИСЛАМИ: доходит ли сжатие до
 * инструмента, где прилипание съедает смену ноты.
 *
 * Чистый класс без DOM и без таймеров: сэмплирует приложение (раз в
 * публикацию состояния), время приходит аргументом. Экспорт — JSON-строка.
 */

/** Интервал сэмплирования, мс: 20 кадров в секунду хватает с запасом. */
export const SAMPLE_INTERVAL_MS = 50;

/** Предел журнала: 2000 сэмплов = ~100 секунд непрерывной записи. */
export const MAX_SAMPLES = 2000;

/** Один сэмпл: момент (мс от старта записи) и каналы рук. */
export type CaptureSample = {
  /** Мс от старта записи. */
  readonly tMs: number;
  /** Высота правой руки, 0…1 (это нота). */
  readonly rightHeight: number;
  /** Прижатый палец правой руки, 0…4. */
  readonly rightStop: number;
  /** Качание пальца правой руки, рад (бенд до зажима). */
  readonly rightBend: number;
  /** Раскрытость левой ладони, 0…1 (это громкость аккордов). */
  readonly leftOpenness: number;
  /** Горизонталь левой руки, 0…1 (колесо аккордов). */
  readonly leftX: number;
  /** Итоговая нота (после лада), MIDI; null — ноты нет. */
  readonly pitch: number | null;
};

export type Recorder = {
  /** Начать запись. Повторный старт — пустой номер. */
  readonly start: (nowMs: number) => void;
  /** Добавить сэмпл (вызывает приложение на публикации состояния). */
  readonly sample: (
    nowMs: number,
    channels: ReadonlyMap<string, number>,
    pitch: number | null,
  ) => void;
  /** Остановить запись. */
  readonly stop: () => void;
  readonly recording: () => boolean;
  /** Время записи, мс (0 — не писали). */
  readonly durationMs: () => number;
  /** Выгрузить журнал JSON-строкой. */
  readonly exportJson: () => string;
};

/** Создать рекордер. */
export const createRecorder = (options?: {
  readonly sampleIntervalMs?: number;
  readonly maxSamples?: number;
}): Recorder => {
  const interval = options?.sampleIntervalMs ?? SAMPLE_INTERVAL_MS;
  const max = options?.maxSamples ?? MAX_SAMPLES;

  let recording = false;
  let startMs = 0;
  let lastSampleMs = Number.NEGATIVE_INFINITY;
  let samples: CaptureSample[] = [];

  return {
    start: (nowMs) => {
      if (recording) return;
      recording = true;
      startMs = nowMs;
      lastSampleMs = Number.NEGATIVE_INFINITY;
      samples = [];
    },

    sample: (nowMs, channels, pitch) => {
      if (!recording) return;
      if (!Number.isFinite(nowMs)) return;
      if (nowMs - lastSampleMs < interval) return;
      lastSampleMs = nowMs;

      const num = (channel: string): number => {
        const value = channels.get(channel);
        return value === undefined || !Number.isFinite(value) ? 0 : value;
      };

      samples.push({
        tMs: Math.round(nowMs - startMs),
        rightHeight: num('right.height'),
        rightStop: num('right.stop') * 4,
        rightBend: num('right.bend'),
        leftOpenness: num('left.openness'),
        leftX: num('left.x'),
        pitch: pitch !== null && Number.isFinite(pitch) ? Math.round(pitch * 100) / 100 : null,
      });
      if (samples.length > max) samples.splice(0, samples.length - max);
    },

    stop: () => {
      recording = false;
    },

    recording: () => recording,

    durationMs: () => (recording || samples.length === 0 ? 0 : (samples[samples.length - 1]?.tMs ?? 0)),

    exportJson: () =>
      JSON.stringify(
        {
          capturedAt: 'audio-clock-ms',
          intervalMs: interval,
          samples,
        },
        null,
        2,
      ),
  };
};
