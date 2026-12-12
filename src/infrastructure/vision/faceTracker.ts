/**
 * Трекер лица: ленивая загрузка FaceLandmarker (M4+).
 *
 * Тот же принцип, что у руки: динамический импорт (тот же WASM-чанк),
 * локальная модель из `public/vision/` (FR-10), GPU с фолбэком на CPU.
 * Отличие одно — модель лица и blendshapes: моргание берём из готовой
 * оценки (eyeBlinkLeft/Right), а не из геометрии века.
 *
 * Лицо — ОПЦИЯ внутри камеры: если модель лица не загрузилась, руки
 * продолжают работать; адаптер решает это по `load() === false`.
 */

import type { FaceLandmarker } from '@mediapipe/tasks-vision';
import type { FacePoint } from '~/infrastructure/vision/faceGeometry';
import { blinkStrength } from '~/infrastructure/vision/faceGeometry';

/** Путь к wasm-файлам MediaPipe (раздаются из public/). */
const WASM_BASE_PATH = '/vision/wasm';

/** Путь к модели лица (раздаётся из public/). */
const MODEL_PATH = '/vision/face_landmarker.task';

/** Одно лицо: точки и сила моргания 0…1. */
export type TrackedFace = {
  readonly landmarks: readonly FacePoint[];
  readonly blink: number;
};

/** Трекер лица: то, что нужно адаптеру, и ничего больше. */
export type FaceTracker = {
  /** Загрузить wasm и модель; false — лицо на этом устройстве недоступно. */
  readonly load: () => Promise<boolean>;
  /** Детектировать лицо; null — лица нет. */
  readonly detect: (
    source: HTMLVideoElement | ImageBitmap,
    timestampMs: number,
  ) => TrackedFace | null;
  /** Освободить ресурсы трекера. */
  readonly close: () => void;
};

/** Настройки трекера. */
export type FaceTrackerOptions = {
  readonly wasmBasePath?: string;
  readonly modelPath?: string;
};

/** Создать трекер лица. Загрузка — отдельным `load()`, не при создании. */
export const createFaceTracker = (options?: FaceTrackerOptions): FaceTracker => {
  let landmarker: FaceLandmarker | null = null;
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
      const createOptions = {
        runningMode: 'VIDEO' as const,
        numFaces: 1,
        outputFaceBlendshapes: true,
      };
      try {
        landmarker = await vision.FaceLandmarker.createFromOptions(fileset, {
          baseOptions: { ...baseOptions, delegate: 'GPU' },
          ...createOptions,
        });
      } catch {
        landmarker = await vision.FaceLandmarker.createFromOptions(fileset, {
          baseOptions: { ...baseOptions, delegate: 'CPU' },
          ...createOptions,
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
  ): TrackedFace | null => {
    if (landmarker === null) return null;
    const result = landmarker.detectForVideo(source, timestampMs);
    const landmarks = result.faceLandmarks[0];
    if (landmarks === undefined) return null;
    // Категория blendshape называется categoryName, а не name — приводим
    // к нашей форме, чтобы геометрия не зависела от типов MediaPipe.
    const blink = blinkStrength(
      (result.faceBlendshapes?.[0]?.categories ?? []).map(
        (category) => ({ name: category.categoryName, score: category.score }),
      ),
    );
    return { landmarks, blink };
  };

  const close = (): void => {
    landmarker?.close();
    landmarker = null;
  };

  return { load, detect, close };
};
