import { describe, expect, it } from 'vitest';

import {
  CALIBRATION_CEILING_HZ,
  CALIBRATION_FLOOR_HZ,
  CALIBRATION_MIN_SAMPLES,
  CALIBRATION_MIN_SPAN_HZ,
  estimatePitchRange,
} from '~/domain/audio/calibration';

describe('estimatePitchRange', () => {
  it('замеров мало — оценки нет', () => {
    expect(estimatePitchRange([200, 210, 220])).toBeNull();
    expect(estimatePitchRange([])).toBeNull();
  });

  it('ровный диапазон 200…500 Гц — с запасом по краям', () => {
    const samples = Array.from({ length: 40 }, (_, i) => 200 + (i * 300) / 39);
    const range = estimatePitchRange(samples);

    expect(range).not.toBeNull();
    // Квантиль p10 ровной рампы — не её минимум: это 3-й отсчёт из 40
    // (223 Гц), и с запасом — 234 Гц. Верхний p90 — 36-й отсчёт (477 Гц).
    expect(range?.minHz).toBe(234);
    expect(range?.maxHz).toBe(501);
  });

  it('фальшивый пик не растягивает диапазон', () => {
    const samples = [
      ...Array.from({ length: 20 }, () => 220),
      ...Array.from({ length: 20 }, () => 480),
      1800, // щелчок в микрофон
    ];
    const range = estimatePitchRange(samples);

    expect(range?.maxHz).toBeLessThan(700);
  });

  it('слишком узкий диапазон расширяется до минимального хода', () => {
    const range = estimatePitchRange(Array.from({ length: 20 }, () => 300));
    expect(range).not.toBeNull();
    expect((range?.maxHz ?? 0) - (range?.minHz ?? 0)).toBeGreaterThanOrEqual(CALIBRATION_MIN_SPAN_HZ);
  });

  it('выход за пределы физики обрезается', () => {
    const low = estimatePitchRange(Array.from({ length: 20 }, () => 10));
    expect(low?.minHz).toBe(CALIBRATION_FLOOR_HZ);
    const high = estimatePitchRange(Array.from({ length: 20 }, () => 9000));
    expect(high?.maxHz).toBe(CALIBRATION_CEILING_HZ);
  });

  it('мусорные замеры отбрасываются, но не портят оценку', () => {
    const samples = [
      ...Array.from({ length: CALIBRATION_MIN_SAMPLES }, (_, i) => 300 + i),
      Number.NaN,
      0,
      -100,
    ];
    const range = estimatePitchRange(samples);
    expect(range).not.toBeNull();
    expect(range?.minHz).toBeGreaterThan(0);
  });
});
