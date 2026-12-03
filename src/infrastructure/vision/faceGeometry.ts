/**
 * Геометрия лица: landmarks MediaPipe → музыкальные измерения (M4+).
 *
 * Наклон головы (INPUT-BUS §7: «наклон головы → высота») — это roll,
 * угол линии между внешними уголками глаз. Чистая функция: на входе точки,
 * на выходе число 0…1 — вся математика проверяется синтетическим лицом.
 *
 * Моргание берётся НЕ из геометрии, а из blendshapes FaceLandmarker
 * (eyeBlinkLeft/Right): готовая оценка надёжнее самодельного отношения
 * сторон глаза.
 */

/** Точка landmark лица: доли кадра. */
export type FacePoint = {
  readonly x: number;
  readonly y: number;
  readonly z: number;
};

/** Наклон головы: 0 — голова наклонена к левому плечу, 1 — к правому. */
export const FACE_TILT_RANGE_DEG = 45;

/** Внешний уголок правого глаза (в кадре — слева, камера без зеркала). */
const RIGHT_EYE_OUTER = 33;

/** Внешний уголок левого глаза. */
const LEFT_EYE_OUTER = 263;

/**
 * Наклон головы по линии глаз, 0…1 (0.5 — уровень).
 *
 * Y в координатах кадра растёт ВНИЗ, поэтому положительный угол atan2 —
 * «левый уголок ниже» — это наклон к левому плечу зрителя. Медиана видео
 * зеркальная, но наклон при зеркале не инвертируется для человека:
 * клонишь голову вправо — видишь себя клонящимся вправо. Ось оставляем
 * физической (кадр), роли назначает привязка.
 */
export const faceTilt = (landmarks: readonly FacePoint[]): number | null => {
  const right = landmarks[RIGHT_EYE_OUTER];
  const left = landmarks[LEFT_EYE_OUTER];
  if (right === undefined || left === undefined) return null;
  if (
    !Number.isFinite(right.x) || !Number.isFinite(right.y)
    || !Number.isFinite(left.x) || !Number.isFinite(left.y)
  ) {
    return null;
  }

  const angleRad = Math.atan2(left.y - right.y, left.x - right.x);
  const angleDeg = (angleRad * 180) / Math.PI;
  const clamped = Math.min(Math.max(angleDeg, -FACE_TILT_RANGE_DEG), FACE_TILT_RANGE_DEG);
  const result = (clamped + FACE_TILT_RANGE_DEG) / (2 * FACE_TILT_RANGE_DEG);
  return Number.isFinite(result) ? result : null;
};

/** Оценка моргания из blendshapes: среднее двух глаз, 0…1. */
export const blinkStrength = (scores: readonly { readonly name: string; readonly score: number }[]): number => {
  let sum = 0;
  let count = 0;
  for (const shape of scores) {
    if (shape.name === 'eyeBlinkLeft' || shape.name === 'eyeBlinkRight') {
      sum += shape.score;
      count += 1;
    }
  }
  if (count === 0) return 0;
  return Math.min(Math.max(sum / count, 0), 1);
};
