/**
 * Камерный адаптер: ладонь перед камерой как источник осей (FR-08).
 *
 * Каналы (на каждую руку — свой набор, T2 «собрать термен»):
 *   `right.height`   — ось: высота правой ладони в кадре (0…1)
 *   `right.depth`    — ось: расстояние правой руки до камеры (0…1)
 *   `right.openness` — ось: раскрытость правой ладони (0…1)
 *   `right.pinch`    — триггер: щипок правой рукой
 *   `left.*`         — то же для левой
 *   `hand.points`    — скелет правой руки (для превью)
 *   `left.points`    — скелет левой руки (для превью)
 *
 * Стороны — физические (handedness MediaPipe), а не «ведущая/громкость»:
 * роли назначают привязки, не код адаптера (FR-15).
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
import { createHandTracker } from '~/infrastructure/vision/handTracker';
import type { TrackedHand } from '~/infrastructure/vision/handTracker';
import { filterOneEuro } from '~/domain/util/oneEuro';
import { initialOneEuroState } from '~/domain/util/oneEuro';
import type { OneEuroConfig, OneEuroState } from '~/domain/util/oneEuro';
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
  ) => readonly TrackedHand[];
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
 * Конфигурация 1€-фильтра для осей руки.
 *
 * Рука дрожит (джиттер трекинга), а термен требует плавности. 1€ —
 * адаптивный: на быстром движении не тормозит (minCutoff низкий только
 * для медленного хода), на месте — давит дрожь (beta реагирует на скорость).
 */
const HAND_ONE_EURO: OneEuroConfig = { minCutoff: 1.2, beta: 0.03, dCutoff: 1 };

/** Сколько кадров рука может пропасть, прежде чем оси уйдут в «руки нет». */
const HAND_GRACE_FRAMES = 8;

/** Состояние осей одной руки. */
type HandChannelState = {
  readonly prefix: 'right' | 'left';
  /** Фильтры осей: высота/глубина/раскрытость. */
  readonly filters: {
    height: OneEuroState;
    depth: OneEuroState;
    openness: OneEuroState;
  };
  /** Сколько последних кадров руки не было. */
  missingFrames: number;
  /** Щипок замкнут: триггер на переход, а не на каждый кадр. */
  pinching: boolean;
};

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

  const handCapability = (prefix: 'right' | 'left', title: string): readonly Capability[] => [
    { channel: `${prefix}.height`, label: `${title}: высота`, kind: 'axis', range: { min: 0, max: 1 } },
    { channel: `${prefix}.depth`, label: `${title}: близость`, kind: 'axis', range: { min: 0, max: 1 } },
    { channel: `${prefix}.openness`, label: `${title}: раскрытие`, kind: 'axis', range: { min: 0, max: 1 } },
    { channel: `${prefix}.pinch`, label: `${title}: щипок`, kind: 'trigger' },
  ];

  const capabilities: readonly Capability[] = [
    ...handCapability('right', 'Правая рука'),
    ...handCapability('left', 'Левая рука'),
  ];

  let context: AdapterContext | null = null;
  let video: HTMLVideoElement | null = null;
  let stream: MediaStream | null = null;
  let frameHandle: number | null = null;
  let lastDetectMs = Number.NEGATIVE_INFINITY;
  /** Состояние осей каждой руки: фильтры, гистерезис щипка, грейс потери. */
  const handStates: Record<'right' | 'left', HandChannelState> = {
    right: {
      prefix: 'right',
      filters: { height: initialOneEuroState(), depth: initialOneEuroState(), openness: initialOneEuroState() },
      missingFrames: HAND_GRACE_FRAMES,
      pinching: false,
    },
    left: {
      prefix: 'left',
      filters: { height: initialOneEuroState(), depth: initialOneEuroState(), openness: initialOneEuroState() },
      missingFrames: HAND_GRACE_FRAMES,
      pinching: false,
    },
  };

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
    for (const side of ['right', 'left'] as const) {
      const hand = hands.find((candidate) => candidate.hand === side);
      const state = handStates[side];
      const pointsChannel = side === 'right' ? 'hand.points' : 'left.points';

      if (hand === undefined) {
        // Грейс потери: одиночный глитч трекинга не должен обрывать ноту.
        // После HAND_GRACE_FRAMES рука считается ушедшей: близость честно
        // падает в ноль (FR-12: параметр плавно к нейтрали, не замерзает).
        state.missingFrames += 1;
        if (state.missingFrames >= HAND_GRACE_FRAMES) {
          emitAxis(`${side}.depth`, 0, 1);
          emitAxis(`${side}.height`, 0, 0);
          emitAxis(`${side}.openness`, 0, 0);
          state.pinching = false;
        }
        continue;
      }

      state.missingFrames = 0;
      // Скелет руки уходит на шину: интерфейс рисует его, иначе камера
      // работает вслепую.
      ctx.emit({
        kind: 'points',
        source: sourceId,
        channel: pointsChannel,
        tsMs: ctx.nowMs(),
        points: hand.landmarks.map((point) => ({ x: point.x, y: point.y, z: point.z })),
      });

      const measurements = measureHand(hand.landmarks);
      if (measurements === null) continue;

      // Оси проходят 1€-фильтр: дрожь трекинга гасится, взмах — нет.
      const nowMs = performance.now();
      const height = filterOneEuro(measurements.height, nowMs, state.filters.height, HAND_ONE_EURO);
      const depth = filterOneEuro(measurements.depth, nowMs, state.filters.depth, HAND_ONE_EURO);
      const openness = filterOneEuro(measurements.openness, nowMs, state.filters.openness, HAND_ONE_EURO);
      state.filters.height = height.state;
      state.filters.depth = depth.state;
      state.filters.openness = openness.state;

      emitAxis(`${side}.height`, clamp01(height.value), 1);
      emitAxis(`${side}.depth`, clamp01(depth.value), 1);
      emitAxis(`${side}.openness`, clamp01(openness.value), 1);

      if (!state.pinching && measurements.pinchDistance <= PINCH_ON) {
        state.pinching = true;
        const strength = clamp01(
          (PINCH_ON - measurements.pinchDistance) / (PINCH_ON - PINCH_FULL_STRENGTH),
        );
        emitTrigger(`${side}.pinch`, strength, `${side}.pinch`);
      } else if (state.pinching && measurements.pinchDistance >= PINCH_OFF) {
        // Гистерезис: между ON и OFF щипок считается ещё замкнутым, иначе
        // дрожащие пальцы дали бы очередь триггеров.
        state.pinching = false;
      }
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
      for (const side of ['right', 'left'] as const) {
        handStates[side].missingFrames = HAND_GRACE_FRAMES;
        handStates[side].pinching = false;
        handStates[side].filters.height = initialOneEuroState();
        handStates[side].filters.depth = initialOneEuroState();
        handStates[side].filters.openness = initialOneEuroState();
      }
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
