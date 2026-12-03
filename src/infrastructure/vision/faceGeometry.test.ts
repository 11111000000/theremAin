import { describe, expect, it } from 'vitest';

import { blinkStrength, faceTilt } from '~/infrastructure/vision/faceGeometry';
import type { FacePoint } from '~/infrastructure/vision/faceGeometry';

const emptyFace = (): FacePoint[] =>
  Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5, z: 0 }));

const faceWithEyes = (rightY: number, leftY: number): FacePoint[] => {
  const face = emptyFace();
  face[33] = { x: 0.4, y: rightY, z: 0 };
  face[263] = { x: 0.6, y: leftY, z: 0 };
  return face;
};

describe('faceTilt', () => {
  it('глаза на одной линии — уровень (0.5)', () => {
    expect(faceTilt(faceWithEyes(0.5, 0.5))).toBeCloseTo(0.5, 5);
  });

  it('левый уголок ниже — наклон влево от центра шкалы', () => {
    // ~26.6° вниз при диапазоне ±45° — заметно, но не в край.
    const tilt = faceTilt(faceWithEyes(0.5, 0.6));
    expect(tilt).toBeGreaterThan(0.55);
    expect(tilt).toBeLessThan(0.95);
  });

  it('правый уголок ниже — наклон вправо', () => {
    const tilt = faceTilt(faceWithEyes(0.6, 0.5));
    expect(tilt).toBeLessThan(0.45);
    expect(tilt).toBeGreaterThan(0.05);
  });

  it('наклон больше 45° зажимается в край шкалы', () => {
    // dy 0.5 при dx 0.2 — угол больше 45°.
    const tilt = faceTilt(faceWithEyes(0.4, 0.9));
    expect(tilt).toBe(1);
  });

  it('битое лицо — null', () => {
    expect(faceTilt(emptyFace().slice(0, 10))).toBeNull();
    const broken = faceWithEyes(0.5, 0.5);
    broken[263] = { x: Number.NaN, y: 0.5, z: 0 };
    expect(faceTilt(broken)).toBeNull();
    const brokenY = faceWithEyes(0.5, 0.5);
    brokenY[33] = { x: 0.4, y: Number.NaN, z: 0 };
    expect(faceTilt(brokenY)).toBeNull();
  });
});

describe('blinkStrength', () => {
  it('среднее двух глаз', () => {
    const scores = [
      { name: 'eyeBlinkLeft', score: 0.2 },
      { name: 'eyeBlinkRight', score: 0.8 },
      { name: 'browDownLeft', score: 0.9 }, // чужая категория не учитывается
    ];
    expect(blinkStrength(scores)).toBeCloseTo(0.5, 5);
  });

  it('нет категорий глаз — ноль', () => {
    expect(blinkStrength([{ name: 'browDownLeft', score: 1 }])).toBe(0);
  });
});
