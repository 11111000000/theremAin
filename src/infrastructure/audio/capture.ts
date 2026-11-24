/**
 * Захват микрофона на главном потоке: getUserMedia → анализатор → воркер.
 *
 * Что здесь и почему
 * -------------------
 * 1. `getUserMedia` — с выключенной браузерной обработкой: AGC выравнивает
 *    громкость, шумоподавление режет верхний регистр, эхоподавление убирает
 *    то, что приложение должно слышать само. С ними свист превращается в
 *    ровный «псевдо-тон» без динамики, и высоту по нему не отличить от
 *    шума.
 * 2. `AnalyserNode` — окно 2048 отсчётов: этого хватает MPM на нижней
 *    границе диапазона свиста и не даёт задержку, заметную на слух.
 * 3. Воркер детекции высоты — MPM на 2048 отсчётах занимает единицы
 *    миллисекунд; на главном потоке это конкурировало бы с планированием
 *    звука. Буфер уходит в воркер без копирования (Transferable).
 *
 * Время кадра — `AudioContext.currentTime * 1000`, то есть миллисекунды
 * аудио-часов сценария. `performance.now()` здесь не годится: квантование
 * по сетке поплывёт относительно звука.
 *
 * Чего здесь нет: нот, параметров и сетки. Захват только измеряет; что с
 * измерениями делать — решают привязки.
 */

import type { LevelFrame, PitchFrame } from '~/domain/audio/types';

import {
  createMicAudioContext,
  ensureAudioContextRunning,
  takeMicAudioContext,
} from './micAudioContext';
import type { PitchRequest, PitchResponse } from './pitchCore';

/** Размер окна анализатора по умолчанию. */
export const DEFAULT_FFT_SIZE = 2048;

/**
 * Порог clarity по умолчанию.
 *
 * Тот же порог, что и в ядре (`pitchCore.ts`), но продублирован: главный
 * поток не должен тянуть в свой бандл `pitchy` — он живёт только в воркере.
 */
export const DEFAULT_CLARITY_THRESHOLD = 0.9;

/**
 * Граница «верха» спектра: выше 4 кГц — шум и дыхание, а не свист.
 */
const HIGH_FREQ_THRESHOLD_HZ = 4000;

/**
 * Сколько кадр высоты может ждать своего часа.
 *
 * Воркер отвечает за единицы миллисекунд, а кадры идут раз в 16–33 мс, так
 * что нормальный ответ приходит на следующем же кадре. Если воркер
 * подвис, «старая» высота должна исчезнуть, а не висеть на оси вечно.
 */
const PITCH_FRAME_MAX_AGE_MS = 100;

/**
 * Ограничения микрофона.
 *
 * Браузерная обработка выключена целиком: AGC съедает динамику свиста,
 * шумоподавление вырезает верхний регистр, а эхоподавление убирает звук,
 * который приложение обязано слышать. `channelCount: 1` — MPM работает с
 * монофонным сигналом, а многоканальный вход только раздувает данные.
 */
const MIC_CONSTRAINTS: MediaStreamConstraints = {
  audio: {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    channelCount: 1,
  },
  video: false,
};

/** Кадр, отданный потребителю захвата. */
export type MicSample = {
  /**
   * Кадр высоты из воркера; null, если воркер ещё не ответил (или его ответ
   * устарел). Высота приходит с задержкой в один кадр — это нормально: она
   * измеряется в воркере, а кадр снимается на следующем тике. Своё время
   * кадр несёт внутри (`timestampMs`), поэтому слушатель знает, насколько
   * высота отстаёт.
   */
  readonly pitch: PitchFrame | null;
  /** Кадр уровня, посчитанный на главном потоке. */
  readonly level: LevelFrame;
};

export type MicCaptureOptions = {
  readonly fftSize?: number;
  readonly clarityThreshold?: number;
  readonly onSample: (sample: MicSample) => void;
  readonly onError?: (message: string) => void;
};

export type MicCaptureHandle = {
  readonly stop: () => void;
};

/**
 * RMS сигнала.
 *
 * Считается на главном потоке: детектору ударов уровень нужен сразу, а
 * ждать ответа воркера нельзя — удар длится десятки миллисекунд.
 */
export const computeRms = (buffer: Float32Array): number => {
  // Пустой буфер — это «сигнала нет», а не 0/0: без этой проверки RMS
  // становится NaN, и NaN уезжает в параметр как «испорченный» звук.
  if (buffer.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < buffer.length; i += 1) {
    const sample = buffer[i] ?? 0;
    sum += sample * sample;
  }
  return Math.sqrt(sum / buffer.length);
};

/**
 * Спектральный центроид в Гц: «центр тяжести» спектра.
 *
 * По нему удар сортируется на kick/snare/hat: у барабана низ тяжёлый, у
 * тарелки — верхний регистр. Считается по амплитудам (не по энергиям):
 * центроид — это средняя взвешенная частота, а не средний квадрат.
 */
export const computeCentroidHz = (
  frequencyData: Uint8Array,
  sampleRate: number,
  fftSize: number,
): number => {
  if (sampleRate <= 0 || fftSize <= 0) return 0;
  const binWidthHz = sampleRate / fftSize;
  let weighted = 0;
  let total = 0;
  for (let i = 0; i < frequencyData.length; i += 1) {
    const byte = frequencyData[i] ?? 0;
    if (byte === 0) continue;
    const magnitude = byte / 255;
    weighted += i * binWidthHz * magnitude;
    total += magnitude;
  }
  if (total <= 0) return 0;
  return weighted / total;
};

/**
 * Доля энергии спектра выше ~4 кГц (0…1).
 *
 * Свист даёт мало верхних частот, вдох и шорох — много. Это и есть признак
 * «дыхания». Энергия считается как квадрат амплитуды: байты из
 * `getByteFrequencyData` пришли в дБ, а для доли энергии нужна линейная
 * величина.
 */
export const computeHighFreqRatio = (
  frequencyData: Uint8Array,
  sampleRate: number,
  fftSize: number,
): number => {
  if (sampleRate <= 0 || fftSize <= 0) return 0;
  const binWidthHz = sampleRate / fftSize;
  let high = 0;
  let total = 0;
  for (let i = 0; i < frequencyData.length; i += 1) {
    const byte = frequencyData[i] ?? 0;
    if (byte === 0) continue;
    const magnitude = byte / 255;
    const energy = magnitude * magnitude;
    total += energy;
    if (i * binWidthHz >= HIGH_FREQ_THRESHOLD_HZ) high += energy;
  }
  if (total <= 0) return 0;
  return high / total;
};

/**
 * Запустить захват микрофона.
 *
 * Возвращает ручку управления; `stop()` убирает всё: дорожки микрофона,
 * узлы графа, воркер, кадры RAF и аудио-контекст (контекст микрофона —
 * наш, выходной контекст приложения он не трогает).
 */
export const startMicCapture = async (
  options: MicCaptureOptions,
): Promise<MicCaptureHandle> => {
  const fftSize = options.fftSize ?? DEFAULT_FFT_SIZE;
  const clarityThreshold = options.clarityThreshold ?? DEFAULT_CLARITY_THRESHOLD;

  // Контекст забираем ДО первого await: к этому моменту он уже создан и
  // запущен внутри действия пользователя (см. `micAudioContext`). Создать
  // его здесь, после `await getUserMedia`, на iOS уже бесполезно — жест к
  // тому моменту мёртв, и контекст останется suspended навсегда.
  const ctx = takeMicAudioContext() ?? createMicAudioContext();
  if (ctx === null) {
    throw new Error('браузер не дал создать аудио-контекст — микрофон недоступен');
  }

  let stream: MediaStream | null = null;
  let source: MediaStreamAudioSourceNode | null = null;
  let analyser: AnalyserNode | null = null;
  let worker: Worker | null = null;
  let rafId: number | null = null;
  let latestPitch: PitchFrame | null = null;
  let stopped = false;

  /**
   * Убрать всё, что держит захват.
   *
   * Порядок важен: сначала кадры и воркер (иначе прилетает ответ на уже
   * убитый воркер), потом узлы графа, потом дорожки микрофона — иначе у
   * пользователя горит индикатор микрофона при уже мёртвом захвате.
   */
  const teardown = (): void => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (worker !== null) {
      worker.onmessage = null;
      worker.terminate();
      worker = null;
    }
    if (source !== null) {
      try {
        source.disconnect();
      } catch {
        /* уже отключён */
      }
      source = null;
    }
    if (analyser !== null) {
      try {
        analyser.disconnect();
      } catch {
        /* уже отключён */
      }
      analyser = null;
    }
    if (stream !== null) {
      for (const track of stream.getTracks()) track.stop();
      stream = null;
    }
    latestPitch = null;
    void ctx.close().catch(() => {
      /* уже закрыт */
    });
  };

  try {
    if (typeof navigator === 'undefined' || typeof navigator.mediaDevices?.getUserMedia !== 'function') {
      throw new Error('браузер не даёт доступ к микрофону (нет getUserMedia)');
    }
    stream = await navigator.mediaDevices.getUserMedia(MIC_CONSTRAINTS);

    if (!(await ensureAudioContextRunning(ctx))) {
      throw new Error(
        'браузер не запустил аудио-контекст (iOS требует запуска из касания) — микрофон не слышно',
      );
    }

    source = ctx.createMediaStreamSource(stream);
    analyser = ctx.createAnalyser();
    analyser.fftSize = fftSize;
    // Анализатор намеренно НЕ подключается к ctx.destination: иначе звук из
    // колонок вернётся в микрофон и приложение услышит сам себя.
    source.connect(analyser);

    const sampleRate = ctx.sampleRate;

    worker = new Worker(new URL('./pitchWorker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (event: MessageEvent<PitchResponse>): void => {
      const data = event.data;
      if (data.type === 'frame') {
        latestPitch = {
          hz: data.hz,
          clarity: data.clarity,
          rms: data.rms,
          timestampMs: data.timestampMs,
        };
      } else if (data.type === 'error') {
        options.onError?.(data.message);
      }
    };
    const configure: PitchRequest = {
      type: 'configure',
      fftSize,
      sampleRate,
      clarityThreshold,
    };
    worker.postMessage(configure);

    const timeBuffer = new Float32Array(fftSize);
    const frequencyBuffer = new Uint8Array(analyser.frequencyBinCount);

    /** Высота, если воркер ответил недавно; иначе — её нет. */
    const currentPitch = (): PitchFrame | null => {
      if (latestPitch === null) return null;
      const ageMs = ctx.currentTime * 1000 - latestPitch.timestampMs;
      return ageMs <= PITCH_FRAME_MAX_AGE_MS ? latestPitch : null;
    };

    const tick = (): void => {
      if (stopped || analyser === null) return;
      analyser.getFloatTimeDomainData(timeBuffer);
      const timestampMs = ctx.currentTime * 1000;
      const rms = computeRms(timeBuffer);
      analyser.getByteFrequencyData(frequencyBuffer);

      const level: LevelFrame = {
        rms,
        centroidHz: computeCentroidHz(frequencyBuffer, sampleRate, fftSize),
        highFreqRatio: computeHighFreqRatio(frequencyBuffer, sampleRate, fftSize),
        timestampMs,
      };

      if (worker !== null) {
        // Копия для передачи: оригинал остаётся на главном потоке (по нему
        // же посчитан RMS), а копия уходит в воркер без копирования.
        const transfer = new Float32Array(timeBuffer);
        try {
          worker.postMessage(
            {
              type: 'sample',
              buffer: transfer,
              sampleRate,
              timestampMs,
            } satisfies PitchRequest,
            [transfer.buffer as ArrayBuffer],
          );
        } catch {
          /* буфер куда-то уже ушёл — кадр пропускаем, захват не роняем */
        }
      }

      options.onSample({ pitch: currentPitch(), level });
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
  } catch (err) {
    teardown();
    throw err;
  }

  return {
    stop: (): void => {
      if (stopped) return;
      stopped = true;
      teardown();
    },
  };
};
