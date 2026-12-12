/**
 * Трекер руки: ленивая загрузка MediaPipe HandLandmarker.
 *
 * Ленивость — не украшение: `@mediapipe/tasks-vision` — это мегабайты WASM,
 * и статический импорт раздул бы базовый бандл сверх бюджета FR-06
 * (<250 KB gzip без камерного адаптера). Поэтому модуль импортируется
 * динамически только при `load()` — камеру включают по кнопке, и платит
 * за это лишь тот, кто её включил.
 *
 * Wasm и модель лежат в `public/vision/` и раздаются с приложением:
 * никакого CDN — кадры не должны покидать браузер даже за моделью
 * (FR-10). Модель не скачалась или файл отсутствует — `load()` вернёт
 * false, и адаптер тихо выключит источник: камера — опция, а не
 * необходимость.
 *
 * Отказ GPU-делегата — не ошибка: часть браузеров/драйверов не даёт
 * WebGPU, и трекер честно пробует CPU, прежде чем сдаться.
 */

import type { HandLandmarker } from '@mediapipe/tasks-vision';
import type { HandPoint } from '~/infrastructure/vision/handGeometry';

/** Путь к wasm-файлам MediaPipe (раздаются из public/). */
const WASM_BASE_PATH = '/vision/wasm';

/** Путь к модели руки (раздаётся из public/). */
const MODEL_PATH = '/vision/hand_landmarker.task';

/** Одна рука: её точки и сторона. */
export type TrackedHand = {
  readonly landmarks: readonly HandPoint[];
  /** 'left' | 'right' — handedness от MediaPipe. */
  readonly hand: 'left' | 'right';
};

/** Трекер руки: то, что нужно адаптеру, и ничего больше. */
export type HandTracker = {
  /** Загрузить wasm и модель; false — камера на этом устройстве недоступна. */
  readonly load: () => Promise<boolean>;
  /**
   * Детектировать руки в кадре.
   *
   * Возвращает массив рук; каждая рука — 21 landmark. Пустой массив —
   * руки в кадре нет. `timestampMs` должен расти между вызовами.
   */
  readonly detect: (
    source: HTMLVideoElement | ImageBitmap,
    timestampMs: number,
  ) => readonly TrackedHand[];
  /** Освободить ресурсы трекера. */
  readonly close: () => void;
};

/** Настройки трекера. */
export type HandTrackerOptions = {
  readonly wasmBasePath?: string;
  readonly modelPath?: string;
};

/** Создать трекер. Загрузка — отдельным `load()`, не при создании. */
export const createHandTracker = (options?: HandTrackerOptions): HandTracker => {
  let landmarker: HandLandmarker | null = null;
  /** Загрузка уже провалилась: повторять её на каждом кадре бессмысленно. */
  let failed = false;

  const load = async (): Promise<boolean> => {
    if (landmarker !== null) return true;
    if (failed) return false;
    try {
      const vision = await import('@mediapipe/tasks-vision');
      const fileset = await vision.FilesetResolver.forVisionTasks(
        options?.wasmBasePath ?? WASM_BASE_PATH,
      );
      const baseOptions = {
        modelAssetPath: options?.modelPath ?? MODEL_PATH,
      };
      try {
        landmarker = await vision.HandLandmarker.createFromOptions(fileset, {
          baseOptions: { ...baseOptions, delegate: 'GPU' },
          runningMode: 'VIDEO',
          // Две руки — сам термен: высота и громкость живут на разных руках.
          numHands: 2,
        });
      } catch {
        // GPU недоступен (драйвер, софтверный рендеринг) — CPU медленнее,
        // но работает; без этой ветки камера бы «не работала вообще».
        landmarker = await vision.HandLandmarker.createFromOptions(fileset, {
          baseOptions: { ...baseOptions, delegate: 'CPU' },
          runningMode: 'VIDEO',
          numHands: 2,
        });
      }
      return true;
    } catch {
      failed = true;
      return false;
    }
  };

  const detect = (
    source: HTMLVideoElement | ImageBitmap,
    timestampMs: number,
  ): readonly TrackedHand[] => {
    if (landmarker === null) return [];
    const result = landmarker.detectForVideo(source, timestampMs);
    const hands: TrackedHand[] = [];
    for (let i = 0; i < result.landmarks.length; i += 1) {
      const landmarks = result.landmarks[i];
      // Handedness приходит списком категорий; берём первую.
      const label = result.handedness?.[i]?.[0]?.categoryName;
      if (landmarks === undefined) continue;
      hands.push({ landmarks, hand: label === 'Left' ? 'left' : 'right' });
    }
    return hands;
  };

  const close = (): void => {
    landmarker?.close();
    landmarker = null;
  };

  return { load, detect, close };
};
