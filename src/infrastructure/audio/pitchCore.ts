/**
 * Ядро детекции высоты: протокол обмена с воркером и чистая обработка кадра.
 *
 * Почему ядро отдельно от воркера
 * ------------------------------
 * Файл воркера (`pitchWorker.ts`) — это клей: он существует только ради
 * подписки на `message` и в тестах не импортируется (в Node нет `self`).
 * Всё, что можно проверить без браузера, живёт здесь: тест гоняет протокол
 * напрямую, подменяя «отправку ответа».
 *
 * Почему MPM (`pitchy`), а не YIN
 * ------------------------------
 * McLeod Pitch Method на монофонном сигнале (свист, голос) увереннее
 * учебного YIN при той же задержке, а `pitchy` (4 КБ, MIT, без зависимостей)
 * отдаёт `[pitch, clarity]`, где clarity — высота пика NSDF (0…1). Кадр
 * принимается, только если clarity не ниже порога; ниже порога MPM сама
 * возвращает `pitch = 0` — это её сигнал «не решила».
 *
 * Порог применяется дважды: `pitchy` использует его для выбора пика NSDF
 * (какой максимум считать основным, а не полутоном ниже), а ядро — как
 * гейт приёмки кадра. Оба значения приходят одним числом из `configure`,
 * поэтому «настроить чувствительность» — одна ручка, а не две.
 *
 * Время в ответе — сценарное (мс аудио-часов), оно приходит из запроса и
 * не пересчитывается здесь: пересчёт на стороне воркера сдвинул бы кадр
 * относительно сетки.
 */

import { PitchDetector } from 'pitchy';

import { DEFAULT_CLARITY_GATE } from '~/domain/audio/tune';

/** Запрос: перенастроить детектор. */
export type PitchConfigureRequest = {
  readonly type: 'configure';
  /** Размер кадра, на который создаётся детектор. */
  readonly fftSize: number;
  readonly sampleRate: number;
  /** Порог clarity: кадр с clarity ниже не принимается. */
  readonly clarityThreshold: number;
};

/** Запрос: обработать один кадр времени. */
export type PitchSampleRequest = {
  readonly type: 'sample';
  /** Кадр времени (time domain) из `getFloatTimeDomainData`. */
  readonly buffer: Float32Array;
  readonly sampleRate: number;
  /** Сценарное время кадра, мс аудио-часов. */
  readonly timestampMs: number;
};

export type PitchRequest = PitchConfigureRequest | PitchSampleRequest;

/** Ответ: кадр высоты. */
export type PitchFrameMessage = {
  readonly type: 'frame';
  /** Частота в Гц; null — высоты в этом кадре нет. */
  readonly hz: number | null;
  /** Уверенность 0…1 (высота пика NSDF). */
  readonly clarity: number;
  /** RMS сигнала в кадре. */
  readonly rms: number;
  /** Сценарное время кадра, мс аудио-часов. */
  readonly timestampMs: number;
};

/** Ответ: кадр не обработан, но воркер жив. */
export type PitchErrorMessage = {
  readonly type: 'error';
  readonly message: string;
};

export type PitchResponse = PitchFrameMessage | PitchErrorMessage;

/** Состояние детектора между запросами. */
export type PitchCoreState = {
  /** Детектор MPM; null — ещё не создан. */
  detector: PitchDetector<Float32Array> | null;
  fftSize: number;
  sampleRate: number;
  clarityThreshold: number;
  /** Счётчик обработанных кадров — для диагностики «воркер молчит». */
  framesProcessed: number;
};

/** Внешние зависимости обработки: куда уходит ответ. */
export type PitchCoreDeps = {
  readonly reply: (message: PitchResponse) => void;
};

/**
 * Размер кадра по умолчанию — окно ВЫСОТЫ.
 *
 * Захват всегда присылает `configure` с нужным размером, поэтому это значение
 * — только страховка на случай, когда `configure` не дошёл. Страховка должна
 * совпадать с боевым окном (1024, 23 мс): иначе воркер в первый же кадр
 * посчитал бы высоту по вдвое более широкому окну, и первая же нота вышла бы
 * с задержкой вдвое больше нужной.
 *
 * Имя — `PITCH_FALLBACK_FFT_SIZE`, а не `DEFAULT_FFT_SIZE`: в `capture.ts` есть
 * одноимённая константа для ОКНА ПРИЗНАКОВ с другим значением (2048).
 * Одинаковые имена в двух модулях инфраструктуры — ловушка для импорта:
 * ошибка в пути подменяет окно вдвое, и код при этом не падает.
 */
export const PITCH_FALLBACK_FFT_SIZE = 1024;

/**
 * Порог clarity по умолчанию: ниже — кадр отбраковывается.
 *
 * Значение берётся из общего источника истины (`domain/audio/tune`): тот же
 * порог должен быть и в трекере, и в воркере, иначе кадры будут
 * отбрасываться на разных границах.
 */
export const DEFAULT_CLARITY_THRESHOLD = DEFAULT_CLARITY_GATE;

/**
 * Минимальный размер кадра: MPM ищет максимумы NSDF, и на окне меньше
 * 32 отсчётов детектору не на чем строить периодическую структуру.
 */
const MIN_FFT_SIZE = 32;

/** Начальное состояние детектора. */
export const initialPitchState = (): PitchCoreState => ({
  detector: null,
  fftSize: PITCH_FALLBACK_FFT_SIZE,
  sampleRate: 0,
  clarityThreshold: DEFAULT_CLARITY_THRESHOLD,
  framesProcessed: 0,
});

/**
 * RMS кадра.
 *
 * Считается здесь и на главном потоке (`capture.ts`) — намеренно
 * продублировано: воркер не должен тянуть модуль захвата, а модуль захвата
 * не должен тянуть в главный бандл `pitchy`. Алгоритм один и тот же:
 * sqrt(среднее квадратов).
 */
const computeRms = (buffer: Float32Array): number => {
  // Пустой буфер — «сигнала нет», а не 0/0: NaN в RMS испортил бы весь кадр.
  if (buffer.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < buffer.length; i += 1) {
    const sample = buffer[i] ?? 0;
    sum += sample * sample;
  }
  return Math.sqrt(sum / buffer.length);
};

/**
 * Ответ не должен ронять воркер.
 *
 * Исключение в обработчике `message` убивает воркер целиком (в браузере
 * непойманная ошибка в воркере завершает его), поэтому и ошибки протокола,
 * и ошибки самого `reply` глотаются: следующий кадр продолжит работу.
 */
const safeReply = (deps: PitchCoreDeps, message: PitchResponse): void => {
  try {
    deps.reply(message);
  } catch {
    /* Ответ не дошёл — следующий кадр попробует снова. */
  }
};

const isConfigure = (request: PitchRequest): request is PitchConfigureRequest =>
  request.type === 'configure';

const isSample = (request: PitchRequest): request is PitchSampleRequest =>
  request.type === 'sample';

/**
 * Детектор пересоздаётся только при изменении размера кадра: внутри `pitchy`
 * он держит буферы под свой размер, и менять их на каждый кадр — лишняя
 * работа в воркере.
 */
const ensureDetector = (state: PitchCoreState, fftSize: number): void => {
  if (state.detector !== null && state.detector.inputLength === fftSize) return;
  state.detector = PitchDetector.forFloat32Array(fftSize);
  state.fftSize = fftSize;
};

/**
 * Обработка одного запроса протокола.
 *
 * Ответ уходит через `deps.reply` — единственный канал наружу. Ошибки не
 * бросаются: любой сбой превращается в `{ type: 'error' }`, потому что
 * непойманное исключение в воркере завершает его и микрофон молчит до
 * перезапуска захвата.
 */
export const handlePitchRequest = (
  request: PitchRequest,
  deps: PitchCoreDeps,
  state: PitchCoreState = initialPitchState(),
): void => {
  try {
    const kind: string = request.type;

    if (isConfigure(request)) {
      const { fftSize, sampleRate, clarityThreshold } = request;
      if (!Number.isFinite(fftSize) || fftSize < MIN_FFT_SIZE) {
        safeReply(deps, {
          type: 'error',
          message: `fftSize вне диапазона (минимум ${MIN_FFT_SIZE}): ${String(fftSize)}`,
        });
        return;
      }
      if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
        safeReply(deps, {
          type: 'error',
          message: `sampleRate некорректен: ${String(sampleRate)}`,
        });
        return;
      }
      // `pitchy` требует порог строго в (0…1] и сам бросает исключение
      // вне диапазона — проверяем заранее, чтобы ошибка была понятной.
      if (!Number.isFinite(clarityThreshold) || clarityThreshold <= 0 || clarityThreshold > 1) {
        safeReply(deps, {
          type: 'error',
          message: `clarityThreshold вне (0…1]: ${String(clarityThreshold)}`,
        });
        return;
      }
      state.clarityThreshold = clarityThreshold;
      state.sampleRate = sampleRate;
      ensureDetector(state, fftSize);
      if (state.detector !== null) {
        state.detector.clarityThreshold = clarityThreshold;
      }
      return;
    }

    if (isSample(request)) {
      const buffer: unknown = request.buffer;
      if (!(buffer instanceof Float32Array)) {
        safeReply(deps, { type: 'error', message: 'буфер кадра не Float32Array' });
        return;
      }
      if (buffer.length === 0) {
        safeReply(deps, { type: 'error', message: 'пустой буфер кадра' });
        return;
      }
      const sampleRate = request.sampleRate;
      if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
        safeReply(deps, {
          type: 'error',
          message: `sampleRate некорректен: ${String(sampleRate)}`,
        });
        return;
      }
      // Детектор создаётся по факту: если `configure` не пришёл (или пришёл
      // с другим fftSize), кадр всё равно должен обрабатываться, а не
      // молча уходить в hz = null.
      if (state.detector === null || state.detector.inputLength !== buffer.length) {
        ensureDetector(state, buffer.length);
      }
      if (state.detector === null) {
        safeReply(deps, {
          type: 'frame',
          hz: null,
          clarity: 0,
          rms: 0,
          timestampMs: request.timestampMs,
        });
        return;
      }

      const rms = computeRms(buffer);
      const [pitch, clarity] = state.detector.findPitch(buffer, sampleRate);
      const hz = pitch > 0 && clarity >= state.clarityThreshold ? pitch : null;
      state.framesProcessed += 1;
      safeReply(deps, {
        type: 'frame',
        hz,
        clarity,
        rms,
        timestampMs: request.timestampMs,
      });
      return;
    }

    safeReply(deps, { type: 'error', message: `неизвестный тип запроса: ${kind}` });
  } catch (err) {
    safeReply(deps, {
      type: 'error',
      message: err instanceof Error ? err.message : String(err),
    });
  }
};
