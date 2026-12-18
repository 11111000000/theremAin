/**
 * Камерный адаптер: ладонь перед камерой как источник осей (FR-08).
 *
 * Каналы (на каждую руку — свой набор, T2 «собрать термен»):
 *   `<side>.height`  — ось: высота ладони в кадре (0…1)
 *   `right.depth`    — ось: расстояние правой руки до камеры (0…1)
 *   `right.openness` — ось: раскрытость правой ладони (0…1)
 *   `<side>.bowSpeed` — ось: скорость движения (смычок)
 *   `<side>.vibratoDepth` — ось: мелкая периодическая дрожь руки
 *   `<side>.vibratoRate` — ось: частота этой дрожи (Гц)
 *   `<side>.pinch`    — триггер: щипок
 *   `left.*`         — то же для левой
 *   `hand.points`    — скелет правой руки (для превью)
 *   `left.points`    — скелет левой руки (для превью)
 *   `face.tilt`      — ось: наклон головы (0…1, 0.5 — уровень)
 *   `face.presence`  — ось: лицо в кадре (0/1)
 *   `face.blink`     — триггер: моргание (blendshapes, гистерезис)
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
 * Частота: детектор ограничен 60 fps, но не накапливает очередь кадров.
 * Инференс живёт в отдельном воркере; при его отсутствии работает главный
 * поток. Появление/пропажа руки —
 * события уверенности: параметры не замирают навсегда и не дёргаются
 * нулями (FR-12).
 */

import { measureHand } from '~/infrastructure/vision/handGeometry';
import { createHandTracker } from '~/infrastructure/vision/handTracker';
import type { TrackedHand } from '~/infrastructure/vision/handTracker';
import { createFaceTracker } from '~/infrastructure/vision/faceTracker';
import type { FaceTracker } from '~/infrastructure/vision/faceTracker';
import {
  createCameraWorkerClient,
  supportsCameraWorker,
} from '~/infrastructure/vision/cameraWorkerClient';
import type {
  CameraDetection,
  CameraWorkerClient,
} from '~/infrastructure/vision/cameraWorkerClient';
import { faceTilt } from '~/infrastructure/vision/faceGeometry';
import {
  initialBowMotionState,
  initialHandVibratoState,
  measureBowMotion,
  measureHandVibrato,
} from '~/infrastructure/vision/handGesture';
import type { BowMotionState, HandVibratoState } from '~/infrastructure/vision/handGesture';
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

/** Трекер лица: та же схема замены; null — лицо выключено совсем. */
export type CameraFaceTracker = FaceTracker;

/** Верхняя граница частоты детекции, кадров/с: 60 — задержка руки→звук
 * складывается из интервала детекции и рампы голоса, и на 30 fps она
 * уже ~50 мс. Десятая доля секунды слышна как «отставание» (FR-01). */
const FPS_CAP = 60;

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
 * адаптивный: на быстром движении не тормозит (minCutoff поднимается со
 * скоростью), на месте — давит дрожь. Настройка под термен: minCutoff выше
 * «человеческого» дефолта — чувствительность к движению важнее стабильности
 * картинки; остаточную дрожь высоты снимает лад (scale snap).
 */
const HAND_ONE_EURO: OneEuroConfig = { minCutoff: 2.2, beta: 0.05, dCutoff: 1 };

/** Сколько кадров рука может пропасть, прежде чем оси уйдут в «руки нет». */
const HAND_GRACE_FRAMES = 8;

/** Порог моргания: пересёк сверху — моргнул (blendshapes 0…1). */
const BLINK_ON = 0.5;

/** Отпускание моргания: гистерезис против дрожи век. */
const BLINK_OFF = 0.25;

/** Состояние осей одной руки. */
type HandChannelState = {
  readonly prefix: 'right' | 'left';
  /** Фильтры осей: высота/глубина/раскрытость. */
  readonly filters: {
    height: OneEuroState;
    x: OneEuroState;
    depth: OneEuroState;
    openness: OneEuroState;
  };
  bow: BowMotionState;
  vibrato: HandVibratoState;
  /** Сколько последних кадров руки не было. */
  missingFrames: number;
  /** Щипок замкнут: триггер на переход, а не на каждый кадр. */
  pinching: boolean;
  /**
   * Точка отсчёта бенда: угол пальца в момент нажатия. Бенд — отклонение
   * от ЭТОГО угла, а не от вертикали: рука стоит как стоит.
   */
  bendRefAngle: number | null;
  /** Какой палец прижат в точке отсчёта: сменился — отсчёт заново. */
  bendRefStop: number;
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

/**
 * Угол качания пальца, дающий полный бенд, радианы (~17°): лёгкое
 * качание кончиком уже слышно, решительное — полный бенд.
 */
const BEND_ANGLE_SPAN_RAD = 0.3;

export type CameraAdapterOptions = {
  readonly sourceId?: string;
  readonly tracker?: CameraTracker;
  /**
   * Трекер лица: не указан — дефолтный MediaPipe; null — лицо выключено
   * (тесты, устройства без модели).
   */
  readonly faceTracker?: CameraFaceTracker | null;
  readonly workerFactory?: () => CameraWorkerClient | null;
};

/** Создать камерный адаптер. Источник при создании не активен. */
export const createCameraAdapter = (options?: CameraAdapterOptions): InputAdapter => {
  const sourceId = options?.sourceId ?? 'camera';

  const handCapability = (prefix: 'right' | 'left', title: string): readonly Capability[] => [
    { channel: `${prefix}.height`, label: `${title}: высота`, kind: 'axis', range: { min: 0, max: 1 } },
    { channel: `${prefix}.x`, label: `${title}: по горизонтали`, kind: 'axis', range: { min: 0, max: 1 } },
    { channel: `${prefix}.depth`, label: `${title}: близость`, kind: 'axis', range: { min: 0, max: 1 } },
    { channel: `${prefix}.openness`, label: `${title}: раскрытие`, kind: 'axis', range: { min: 0, max: 1 } },
    { channel: `${prefix}.stop`, label: `${title}: палец-стоп`, kind: 'axis', range: { min: 0, max: 1 } },
    { channel: `${prefix}.bend`, label: `${title}: изгиб пальца (бенд)`, kind: 'axis', range: { min: 0, max: 1 } },
    { channel: `${prefix}.bowSpeed`, label: `${title}: скорость смычка`, kind: 'axis', range: { min: 0, max: 1 } },
    { channel: `${prefix}.vibratoDepth`, label: `${title}: вибрация руки`, kind: 'axis', range: { min: 0, max: 1 } },
    { channel: `${prefix}.vibratoRate`, label: `${title}: частота вибрации`, kind: 'axis', range: { min: 0, max: 12 }, unit: 'Гц' },
    { channel: `${prefix}.pinch`, label: `${title}: щипок`, kind: 'trigger' },
  ];

  const capabilities: readonly Capability[] = [
    ...handCapability('right', 'Правая рука'),
    ...handCapability('left', 'Левая рука'),
    { channel: 'face.tilt', label: 'Наклон головы', kind: 'axis', range: { min: 0, max: 1 } },
    { channel: 'face.presence', label: 'Лицо в кадре', kind: 'axis', range: { min: 0, max: 1 } },
    { channel: 'face.blink', label: 'Моргание', kind: 'trigger' },
  ];

  let context: AdapterContext | null = null;
  let video: HTMLVideoElement | null = null;
  let stream: MediaStream | null = null;
  let frameHandle: number | null = null;
  let lastDetectMs = Number.NEGATIVE_INFINITY;
  let workerClient: CameraWorkerClient | null = null;
  let workerBusy: Promise<void> | null = null;
  let workerFaceLoaded = false;
  /** Состояние осей каждой руки: фильтры, гистерезис щипка, грейс потери. */
  const handStates: Record<'right' | 'left', HandChannelState> = {
    right: {
      prefix: 'right',
      filters: { height: initialOneEuroState(), x: initialOneEuroState(), depth: initialOneEuroState(), openness: initialOneEuroState() },
      bow: initialBowMotionState(),
      vibrato: initialHandVibratoState(),
      missingFrames: HAND_GRACE_FRAMES,
      pinching: false,
      bendRefAngle: null,
      bendRefStop: 0,
    },
    left: {
      prefix: 'left',
      filters: { height: initialOneEuroState(), x: initialOneEuroState(), depth: initialOneEuroState(), openness: initialOneEuroState() },
      bow: initialBowMotionState(),
      vibrato: initialHandVibratoState(),
      missingFrames: HAND_GRACE_FRAMES,
      pinching: false,
      bendRefAngle: null,
      bendRefStop: 0,
    },
  };

 /**
   * Адаптер остановлен: поздние шаги асинхронного старта не должны ни
   * включать камеру, ни запускать цикл детекции (та же схема, что у
   * микрофонного адаптера).
   */
  let stopped = false;
  /**
   * Лицо — опция внутри камеры: модель лица не загрузилась — руки
   * продолжают работать. Поэтому отдельный флаг, а не общий на камеру.
   */
  let faceEnabled = false;
  let faceTracker: CameraFaceTracker | null = null;
  let faceMissingFrames = 0;
  /** Моргание замкнуто: триггер на переход, как у щипка. */
  let blinking = false;
  let faceTiltFilter: OneEuroState = initialOneEuroState();

  const emitAxis = (channel: string, value: number, confidence: number): void => {
    context?.emit({ kind: 'axis', source: sourceId, channel, value, tsMs: context.nowMs(), confidence });
  };

  const emitTrigger = (channel: string, strength: number, label: string): void => {
    context?.emit({ kind: 'trigger', source: sourceId, channel, tsMs: context.nowMs(), strength, label });
  };

  /** Готовый результат детекции → измерения → события. */
  const processDetections = (detection: CameraDetection, timestampMs: number): void => {
    const ctx = context;
    if (ctx === null || video === null) return;

    const face = faceEnabled ? detection.face : null;
    if (face !== null) {
      faceMissingFrames = 0;
      emitAxis('face.presence', 1, 1);
      const tiltRaw = faceTilt(face.landmarks);
      if (tiltRaw !== null) {
        const tilt = filterOneEuro(tiltRaw, timestampMs, faceTiltFilter, HAND_ONE_EURO);
        faceTiltFilter = tilt.state;
        emitAxis('face.tilt', clamp01(tilt.value), 1);
      }
      if (!blinking && face.blink >= BLINK_ON) {
        blinking = true;
        emitTrigger(
          'face.blink',
          clamp01((face.blink - BLINK_OFF) / (BLINK_ON - BLINK_OFF)),
          'face.blink',
        );
      } else if (blinking && face.blink <= BLINK_OFF) {
        blinking = false;
      }
    }

    if (faceEnabled) {
      faceMissingFrames += 1;
      if (faceMissingFrames >= HAND_GRACE_FRAMES) {
        emitAxis('face.presence', 0, 1);
        emitAxis('face.tilt', 0, 0);
        blinking = false;
      }
    }

    const hands = detection.hands;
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
          emitAxis(`${side}.x`, 0, 0);
          emitAxis(`${side}.openness`, 0, 0);
          emitAxis(`${side}.stop`, 0, 1);
          emitAxis(`${side}.bend`, 0, 1);
          emitAxis(`${side}.bowSpeed`, 0, 1);
          emitAxis(`${side}.vibratoDepth`, 0, 1);
          emitAxis(`${side}.vibratoRate`, 5.5, 1);
          state.pinching = false;
          state.bow = initialBowMotionState();
          state.vibrato = initialHandVibratoState();
          state.bendRefAngle = null;
          state.bendRefStop = 0;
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
      const nowMs = timestampMs;
      const height = filterOneEuro(measurements.height, nowMs, state.filters.height, HAND_ONE_EURO);
      const x = filterOneEuro(measurements.palmX, nowMs, state.filters.x, HAND_ONE_EURO);
      const depth = filterOneEuro(measurements.depth, nowMs, state.filters.depth, HAND_ONE_EURO);
      const openness = filterOneEuro(measurements.openness, nowMs, state.filters.openness, HAND_ONE_EURO);
      const bow = measureBowMotion(
        { palmX: x.value, height: height.value },
        nowMs,
        state.bow,
        openness.value,
      );
      // Вибрато — по качанию КОНЧИКА пальца вбок (пальцы вверх — качка
      // горизонтальная), а не по тряске всей ладони.
      const vibrato = measureHandVibrato(measurements.fingerRock, nowMs, state.vibrato);
      state.filters.height = height.state;
      state.filters.x = x.state;
      state.filters.depth = depth.state;
      state.filters.openness = openness.state;
      state.bow = bow.state;
      state.vibrato = vibrato.state;

      emitAxis(`${side}.height`, clamp01(height.value), 1);
      emitAxis(`${side}.x`, clamp01(x.value), 1);
      emitAxis(`${side}.depth`, clamp01(depth.value), 1);
      emitAxis(`${side}.openness`, clamp01(openness.value), 1);
      // Гриф: номер прижатого пальца нормируется в 0…1 (0 — открытая).
      // Без 1€-фильтра: позиция дискретна, фильтр только смазал бы переход.
      emitAxis(`${side}.stop`, clamp01(measurements.fingerStop / 4), 1);
      // Бенд — по КАЧАНИЮ пальца, а не по силе сжатия: точка отсчёта
      // берётся в момент нажатия (и при смене пальца), бенд — боковое
      // отклонение кончика от неё. Лёгкое качание уже слышно.
      if (state.bendRefStop !== measurements.fingerStop) {
        state.bendRefStop = measurements.fingerStop;
        state.bendRefAngle = measurements.fingerStop > 0 ? measurements.bendAngle : null;
      }
      const bend = measurements.fingerStop > 0 && state.bendRefAngle !== null
        ? clamp01((measurements.bendAngle - state.bendRefAngle) / BEND_ANGLE_SPAN_RAD)
        : 0;
      emitAxis(`${side}.bend`, bend, 1);
      emitAxis(`${side}.bowSpeed`, bow.motion.speed, 1);
      emitAxis(`${side}.vibratoDepth`, vibrato.vibrato.depth, 1);
      emitAxis(`${side}.vibratoRate`, vibrato.vibrato.rateHz, 1);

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

  const processFrame = async (timestampMs: number): Promise<void> => {
    const currentVideo = video;
    if (currentVideo === null) return;
    if (workerClient === null) {
      processDetections({
        hands: tracker.detect(currentVideo, timestampMs),
        face: faceTracker?.detect(currentVideo, timestampMs) ?? null,
      }, timestampMs);
      return;
    }

    const frame = await createImageBitmap(currentVideo);
    try {
      const detection = await workerClient.detect(frame, timestampMs);
      if (!stopped) processDetections(detection, timestampMs);
    } catch {
      if (stopped) return;
      context?.log('Камера: воркер детекции недоступен — включаю главный поток');
      closeWorker();
      const handLoaded = await tracker.load();
      if (!handLoaded) {
        context?.log('Камера: модель руки недоступна — источник выключен');
        stopVideo();
        tracker.close();
        return;
      }
      faceEnabled = faceEnabled && defaultFaceTracker !== null
        ? await defaultFaceTracker.load()
        : false;
      faceTracker = faceEnabled ? defaultFaceTracker : null;
      faceMissingFrames = HAND_GRACE_FRAMES;
      blinking = false;
      faceTiltFilter = initialOneEuroState();
    } finally {
      frame.close();
    }
  };

  const loop = (): void => {
    if (context === null) return;
    frameHandle = requestAnimationFrame(loop);
    const now = performance.now();
    if (now - lastDetectMs < FRAME_INTERVAL_MS) return;
    lastDetectMs = now;
    if (workerClient === null) {
      void processFrame(now);
      return;
    }
    if (workerBusy !== null) return;
    const job = processFrame(now).finally(() => {
      if (workerBusy === job) workerBusy = null;
    });
    workerBusy = job;
  };

  const tracker: CameraTracker = options?.tracker ?? createHandTracker();
  const defaultFaceTracker: CameraFaceTracker | null =
    options?.faceTracker === undefined ? createFaceTracker() : options.faceTracker;

  const closeWorker = (): void => {
    if (workerClient === null) return;
    const worker = workerClient;
    workerClient = null;
    workerBusy = null;
    worker.close();
  };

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

      faceEnabled = false;
      let workerLoaded = false;
      const forceWorker = options?.workerFactory !== undefined;
      if ((options?.tracker === undefined || forceWorker) && supportsCameraWorker()) {
        workerClient = options?.workerFactory?.() ?? createCameraWorkerClient();
        const workerResult = await workerClient.load(defaultFaceTracker !== null);
        workerLoaded = workerResult.handLoaded;
        workerFaceLoaded = workerResult.faceLoaded;
        if (!workerLoaded) {
          ctx.log('Камера: детектор вне главного потока недоступен — включаю главный поток');
          closeWorker();
        }
      }
      if (stopped) {
        closeWorker();
        for (const track of stream.getTracks()) track.stop();
        stream = null;
        return;
      }

      let loaded = workerLoaded;
      if (!loaded) {
        loaded = await tracker.load();
        if (!loaded) {
          ctx.log('Камера: модель руки недоступна — источник выключен');
          stopVideo();
          tracker.close();
          return;
        }
      }
      if (stopped) {
        if (!workerLoaded) tracker.close();
        for (const track of stream.getTracks()) track.stop();
        stream = null;
        return;
      }

      if (workerLoaded) {
        faceEnabled = workerFaceLoaded;
        if (defaultFaceTracker !== null && !faceEnabled) {
          ctx.log('Камера: модель лица недоступна — лицо выключено');
        }
      } else if (defaultFaceTracker !== null) {
        faceEnabled = await defaultFaceTracker.load();
        if (!faceEnabled) {
          ctx.log('Камера: модель лица недоступна — лицо выключено');
          defaultFaceTracker.close();
          faceTracker = null;
        } else {
          faceTracker = defaultFaceTracker;
          faceMissingFrames = HAND_GRACE_FRAMES;
          blinking = false;
          faceTiltFilter = initialOneEuroState();
        }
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
        handStates[side].bow = initialBowMotionState();
        handStates[side].vibrato = initialHandVibratoState();
      }
      frameHandle = requestAnimationFrame(loop);
    },

    stop: (): void => {
      stopped = true;
      context = null;
      closeWorker();
      stopVideo();
      video?.remove();
      video = null;
      tracker.close();
      if (faceEnabled) faceTracker?.close();
      faceTracker = null;
      faceEnabled = false;
    },
  };
};
