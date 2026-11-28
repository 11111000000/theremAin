/**
 * Камерный адаптер: ладонь перед камерой как источник осей (FR-08).
 *
 * Каналы:
 *   `hand.height`    — ось: высота ладони в кадре (0…1)
 *   `hand.depth`     — ось: расстояние до камеры по видимой кисти (0…1)
 *   `hand.openness`  — ось: раскрытость ладони (0…1)
 *   `hand.presence`  — ось: есть ли рука в кадре (0/1)
 *   `hand.pinch`     — триггер: щипок (большой к указательному)
 *
 * Что измеряется — решает `vision/handGeometry.ts` (чистые функции), что
 * это значит для звука — привязки. Адаптер знает только камеру.
 *
 * Приватность: видео живёт в невидимом `<video>`, никогда не покидает
 * браузер и не рисуется на странице; модель — локальные файлы
 * (docs/POSTANOVKA.md §10). Разрешение запрашивается только в `start()`.
 *
 * Частота: детектор ограничен 30 fps — выше глазу и звуку не нужно, а WASM
 * на каждом кадре 60 fps греет телефон. Появление/пропажа руки —
 * события уверенности: параметры не замирают навсегда и не дёргаются
 * нулями (FR-12).
 */

import { measureHand } from '~/infrastructure/vision/handGeometry';
import type { HandPoint } from '~/infrastructure/vision/handGeometry';
import { createHandTracker } from '~/infrastructure/vision/handTracker';
import type {
  AdapterContext,
  Capability,
  InputAdapter,
} from '~/domain/bus/types';

/** Трекер руки, нужный адаптеру: замена в тестах, дефолт — MediaPipe. */
export type CameraTracker = {
  readonly load: () => Promise<boolean>;
  readonly detect: (
    video: HTMLVideoElement,
    timestampMs: number,
  ) => readonly (readonly HandPoint[])[];
  readonly close: () => void;
};

/** Верхняя граница частоты детекции, кадров/с. */
const FPS_CAP = 30;

/** Интервал между детекциями, мс. */
const FRAME_INTERVAL_MS = 1000 / FPS_CAP;

/** Ширина запроса видео, px: больше не нужно для одной руки. */
const VIDEO_WIDTH = 640;

/** Высота запроса видео, px. */
const VIDEO_HEIGHT = 480;

/** Дистанция щипка, при которой щипок замыкается (нормирована кистью). */
const PINCH_ON = 0.45;

/** Дистанция, при которой щипок размыкается: гистерезис против дребезга. */
const PINCH_OFF = 0.6;

/** Дистанция щипка, дающая полную силу. */
const PINCH_FULL_STRENGTH = 0.15;

/**
 * Контейнер, куда адаптер кладёт видео для показа на экране.
 *
 * Адаптер не знает про интерфейс и не строит его сам: он только опускает
 * свой `<video>` в узел с этим id, если такой узел есть. Связь «узел с
 * известным id» — единственный обход запрета «инфраструктура не знает про
 * presentation»: сам presentation этот узел и создаёт.
 */
const CAMERA_PREVIEW_ID = 'theremain-camera-preview';

const clamp01 = (value: number): number => (value < 0 ? 0 : value > 1 ? 1 : value);

export type CameraAdapterOptions = {
  readonly sourceId?: string;
  readonly tracker?: CameraTracker;
};

/** Создать камерный адаптер. Источник при создании не активен. */
export const createCameraAdapter = (options?: CameraAdapterOptions): InputAdapter => {
  const sourceId = options?.sourceId ?? 'camera';

  const capabilities: readonly Capability[] = [
    { channel: 'hand.height', label: 'Высота ладони', kind: 'axis', range: { min: 0, max: 1 } },
    { channel: 'hand.depth', label: 'Расстояние до камеры', kind: 'axis', range: { min: 0, max: 1 } },
    { channel: 'hand.openness', label: 'Раскрытость ладони', kind: 'axis', range: { min: 0, max: 1 } },
    { channel: 'hand.presence', label: 'Рука в кадре', kind: 'axis', range: { min: 0, max: 1 } },
    { channel: 'hand.pinch', label: 'Щипок', kind: 'trigger' },
  ];

  let context: AdapterContext | null = null;
  let video: HTMLVideoElement | null = null;
  let stream: MediaStream | null = null;
  let frameHandle: number | null = null;
  let lastDetectMs = Number.NEGATIVE_INFINITY;
  /** Щипок замкнут: триггер срабатывает на замыкание, а не на каждый кадр. */
  let pinching = false;
  /**
   * Адаптер остановлен: поздние шаги асинхронного старта не должны ни
   * включать камеру, ни запускать цикл детекции (та же схема, что у
   * микрофонного адаптера).
   */
  let stopped = false;

  const emitAxis = (channel: string, value: number, confidence: number): void => {
    context?.emit({ kind: 'axis', source: sourceId, channel, value, tsMs: context.nowMs(), confidence });
  };

  const emitTrigger = (channel: string, strength: number, label: string): void => {
    context?.emit({ kind: 'trigger', source: sourceId, channel, tsMs: context.nowMs(), strength, label });
  };

  /** Один кадр: детекция → измерения → события. */
  const processFrame = (): void => {
    const ctx = context;
    if (ctx === null || video === null) return;

    const hands = tracker.detect(video, performance.now());
    const landmarks = hands[0];
    const measurements = landmarks === undefined ? null : measureHand(landmarks);

    if (landmarks !== undefined) {
      // Скелет руки уходит на шину: интерфейс рисует его на экране, иначе
      // камера работает вслепую — человек не видит, что именно он делает.
      ctx.emit({
        kind: 'points',
        source: sourceId,
        channel: 'hand.points',
        tsMs: ctx.nowMs(),
        points: landmarks.map((point) => ({ x: point.x, y: point.y, z: point.z })),
      });
    }

    if (measurements === null) {
      // Руки нет — это честное измерение (presence 0), а значения остальных
      // осей не существует: уверенность 0 держит параметры на месте.
      emitAxis('hand.presence', 0, 1);
      emitAxis('hand.height', 0, 0);
      emitAxis('hand.depth', 0, 0);
      emitAxis('hand.openness', 0, 0);
      pinching = false;
      return;
    }

    emitAxis('hand.presence', 1, 1);
    emitAxis('hand.height', measurements.height, 1);
    emitAxis('hand.depth', measurements.depth, 1);
    emitAxis('hand.openness', measurements.openness, 1);

    if (!pinching && measurements.pinchDistance <= PINCH_ON) {
      pinching = true;
      const strength = clamp01(
        (PINCH_ON - measurements.pinchDistance) / (PINCH_ON - PINCH_FULL_STRENGTH),
      );
      emitTrigger('hand.pinch', strength, 'hand.pinch');
    } else if (pinching && measurements.pinchDistance >= PINCH_OFF) {
      // Гистерезис: между ON и OFF щипок считается ещё замкнутым, иначе
      // дрожащие пальцы дали бы очередь триггеров.
      pinching = false;
    }
  };

  const loop = (): void => {
    if (context === null) return;
    frameHandle = requestAnimationFrame(loop);
    const now = performance.now();
    if (now - lastDetectMs < FRAME_INTERVAL_MS) return;
    lastDetectMs = now;
    processFrame();
  };

  const tracker: CameraTracker = options?.tracker ?? createHandTracker();

  /** Остановить видео и цикл: источник выключен — камера обязана молчать. */
  const stopVideo = (): void => {
    if (frameHandle !== null) {
      cancelAnimationFrame(frameHandle);
      frameHandle = null;
    }
    for (const track of stream?.getTracks() ?? []) track.stop();
    stream = null;
    if (video !== null) video.srcObject = null;
    video = null;
  };

  return {
    id: sourceId,
    title: 'Камера',
    capabilities,
    // Камера стартует только по отдельной кнопке: разрешение на видео
    // не должно всплывать вместе с микрофоном (docs/POSTANOVKA.md §10).
    autoStart: false,

    start: async (ctx: AdapterContext): Promise<void> => {
      stopped = false;
      const mediaDevices = globalThis.navigator?.mediaDevices;
      const documentRef = globalThis.document;
      if (mediaDevices === undefined || documentRef === undefined) {
        ctx.log('Камера: недоступна на этом устройстве — источник выключен');
        return;
      }

      try {
        stream = await mediaDevices.getUserMedia({
          video: { width: VIDEO_WIDTH, height: VIDEO_HEIGHT, facingMode: 'user' },
        });
      } catch {
        ctx.log('Камера: доступ не выдан — источник выключен');
        return;
      }
      if (stopped) {
        // Пока ждали разрешение, источник выключили: камера никому не нужна.
        for (const track of stream.getTracks()) track.stop();
        stream = null;
        return;
      }

      const loaded = await tracker.load();
      if (!loaded) {
        ctx.log('Камера: модель руки недоступна — источник выключен');
        stopVideo();
        // Трекер не пригодился: освободить его состояние тоже.
        tracker.close();
        return;
      }
      if (stopped) {
        for (const track of stream.getTracks()) track.stop();
        stream = null;
        return;
      }

      video = documentRef.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.srcObject = stream;
      // Показываем картинку: контейнер создаёт интерфейс, адаптер только
      // кладёт в него видео.
      documentRef.getElementById(CAMERA_PREVIEW_ID)?.append(video);
      try {
        await video.play();
      } catch {
        ctx.log('Камера: видео не запустилось — источник выключен');
        stopVideo();
        return;
      }
      if (stopped) {
        stopVideo();
        return;
      }

      context = ctx;
      lastDetectMs = Number.NEGATIVE_INFINITY;
      pinching = false;
      frameHandle = requestAnimationFrame(loop);
    },

    stop: (): void => {
      stopped = true;
      context = null;
      stopVideo();
      video?.remove();
      video = null;
      tracker.close();
    },
  };
};
