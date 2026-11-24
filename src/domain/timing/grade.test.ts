import { describe, expect, it } from 'vitest';

import {
  buildTimingReport,
  gradeTap,
  LOOSE_WINDOW_MS,
  NEAR_WINDOW_MS,
  TIGHT_WINDOW_MS,
} from '~/domain/timing/grade';

describe('gradeTap', () => {
  it('окна совпадают с объявленными', () => {
    expect(TIGHT_WINDOW_MS).toBe(35);
    expect(NEAR_WINDOW_MS).toBe(70);
    expect(LOOSE_WINDOW_MS).toBe(120);
  });

  it('граница 35 мс: ровно — perfect, чуть дальше — good', () => {
    expect(gradeTap(35).verdict).toBe('perfect');
    expect(gradeTap(35.001).verdict).toBe('good');
  });

  it('граница 70 мс: ровно — good, чуть дальше — loose', () => {
    expect(gradeTap(70).verdict).toBe('good');
    expect(gradeTap(70.001).verdict).toBe('loose');
  });

  it('граница 120 мс: ровно — loose, чуть дальше — miss', () => {
    expect(gradeTap(120).verdict).toBe('loose');
    expect(gradeTap(120.001).verdict).toBe('miss');
  });

  it('знак смещения не влияет на вердикт', () => {
    expect(gradeTap(-35).verdict).toBe('perfect');
    expect(gradeTap(-70).verdict).toBe('good');
    expect(gradeTap(-120).verdict).toBe('loose');
    expect(gradeTap(-200).verdict).toBe('miss');
  });

  it('вердикт сохраняет исходное смещение со знаком', () => {
    expect(gradeTap(-42).deltaMs).toBe(-42);
    expect(gradeTap(42).deltaMs).toBe(42);
  });
});

describe('buildTimingReport', () => {
  it('пустая серия даёт пустой отчёт', () => {
    const report = buildTimingReport([]);
    expect(report.score).toBe(0);
    expect(report.hits).toBe(0);
    expect(report.total).toBe(0);
    expect(report.averageDeltaMs).toBe(0);
    expect(report.byVerdict).toEqual({ perfect: 0, good: 0, loose: 0, miss: 0 });
  });

  it('считает попадания, среднюю ошибку и вердикты', () => {
    // perfect, perfect, perfect, miss
    const report = buildTimingReport([0, 10, -20, 200]);
    expect(report.total).toBe(4);
    expect(report.hits).toBe(3);
    expect(report.byVerdict.perfect).toBe(3);
    expect(report.byVerdict.miss).toBe(1);
    // (100 + 100 + 100 + 0) / 4 = 75
    expect(report.score).toBe(75);
    // (0 + 10 + 20 + 200) / 4 = 57.5
    expect(report.averageDeltaMs).toBe(57.5);
  });

  it('смешанные вердикты усредняются по весам', () => {
    // good, loose, miss
    const report = buildTimingReport([40, 80, 130]);
    expect(report.total).toBe(3);
    expect(report.hits).toBe(2);
    expect(report.byVerdict.good).toBe(1);
    expect(report.byVerdict.loose).toBe(1);
    expect(report.byVerdict.miss).toBe(1);
    // (70 + 40 + 0) / 3 = 36.67 → 37
    expect(report.score).toBe(37);
    expect(report.averageDeltaMs).toBeCloseTo(83.333, 3);
  });

  it('в отчёте присутствуют все четыре ключа, даже с нулём', () => {
    const report = buildTimingReport([0]);
    expect(Object.keys(report.byVerdict).sort()).toEqual(['good', 'loose', 'miss', 'perfect']);
    expect(report.byVerdict.good).toBe(0);
    expect(report.byVerdict.loose).toBe(0);
    expect(report.byVerdict.miss).toBe(0);
    expect(report.byVerdict.perfect).toBe(1);
  });

  it('промахи не попадают в счёт попаданий, но остаются в общей статистике', () => {
    const report = buildTimingReport([500]);
    expect(report.hits).toBe(0);
    expect(report.total).toBe(1);
    expect(report.score).toBe(0);
    expect(report.averageDeltaMs).toBe(500);
  });
});
