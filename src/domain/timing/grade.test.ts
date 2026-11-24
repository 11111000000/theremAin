import { describe, expect, it } from 'vitest';

import {
  buildTimingReport,
  GRID_WINDOW_MS,
  gradeTap,
  NEAR_WINDOW_MS,
  TIGHT_WINDOW_MS,
} from '~/domain/timing/grade';

describe('gradeTap', () => {
  it('окна совпадают с объявленными', () => {
    expect(TIGHT_WINDOW_MS).toBe(35);
    expect(NEAR_WINDOW_MS).toBe(70);
    expect(GRID_WINDOW_MS).toBe(100);
  });

  it('граница 35 мс: ровно — tight, чуть дальше — early/late', () => {
    expect(gradeTap(35).verdict).toBe('tight');
    expect(gradeTap(35.001).verdict).toBe('late');
  });

  it('граница 70 мс: ровно — early/late, чуть дальше — off', () => {
    expect(gradeTap(70).verdict).toBe('late');
    expect(gradeTap(70.001).verdict).toBe('off');
  });

  it('знак смещения различает спешку и опоздание', () => {
    expect(gradeTap(-35).verdict).toBe('tight');
    expect(gradeTap(-40).verdict).toBe('early');
    expect(gradeTap(40).verdict).toBe('late');
    expect(gradeTap(-200).verdict).toBe('off');
    expect(gradeTap(200).verdict).toBe('off');
  });

  it('вердикт сохраняет исходное смещение со знаком', () => {
    expect(gradeTap(-42).deltaMs).toBe(-42);
    expect(gradeTap(42).deltaMs).toBe(42);
  });

  it('нечисловое смещение — промах без NaN в отчёте', () => {
    expect(gradeTap(Number.NaN).verdict).toBe('off');
    expect(gradeTap(Number.NaN).deltaMs).toBe(0);
    expect(gradeTap(Number.POSITIVE_INFINITY).verdict).toBe('off');
  });
});

describe('buildTimingReport', () => {
  it('пустая серия даёт пустой отчёт', () => {
    const report = buildTimingReport([]);
    expect(report.hits).toBe(0);
    expect(report.matched).toBe(0);
    expect(report.total).toBe(0);
    expect(report.hitRate).toBe(0);
    expect(report.meanAbsDeltaMs).toBe(0);
    expect(report.p90AbsDeltaMs).toBe(0);
    expect(report.bestStreak).toBe(0);
    expect(report.byVerdict).toEqual({ early: 0, tight: 0, late: 0, off: 0 });
  });

  it('считает попадания, среднюю ошибку и вердикты', () => {
    // tight, tight, early, off
    const report = buildTimingReport([0, 10, -50, 200]);
    expect(report.total).toBe(4);
    expect(report.hits).toBe(3);
    expect(report.byVerdict.tight).toBe(2);
    expect(report.byVerdict.early).toBe(1);
    expect(report.byVerdict.off).toBe(1);
    expect(report.hitRate).toBeCloseTo(0.75, 5);
    // (0 + 10 + 50 + 200) / 4 = 65
    expect(report.meanAbsDeltaMs).toBe(65);
  });

  it('попадание в сетку шире, чем попадание по точности', () => {
    // 90 мс — мимо по точности (|Δ| > 70), но в сетке (|Δ| ≤ 100).
    const report = buildTimingReport([90]);
    expect(report.hits).toBe(0);
    expect(report.matched).toBe(1);
    expect(report.byVerdict.off).toBe(1);
  });

  it('считает p90 ошибки методом ближайшего ранга', () => {
    const report = buildTimingReport([0, 10, 20, 30, 40, 50, 60, 70, 80, 500]);
    // 10 значений: ранг = ceil(0.9 * 10) = 9 → девятое по величине = 80.
    expect(report.p90AbsDeltaMs).toBe(80);
  });

  it('лучшая серия — самая длинная череда попаданий', () => {
    const report = buildTimingReport([0, 10, 200, 20, 30, 500, 40]);
    // Попадания: 0, 10 → затем промах; 20, 30 → промах; 40.
    expect(report.hits).toBe(5);
    expect(report.bestStreak).toBe(2);
  });

  it('в отчёте присутствуют все четыре ключа, даже с нулём', () => {
    const report = buildTimingReport([0]);
    expect(Object.keys(report.byVerdict).sort()).toEqual(['early', 'late', 'off', 'tight']);
    expect(report.byVerdict.early).toBe(0);
    expect(report.byVerdict.late).toBe(0);
    expect(report.byVerdict.off).toBe(0);
    expect(report.byVerdict.tight).toBe(1);
  });

  it('промахи не попадают в счёт попаданий, но остаются в общей статистике', () => {
    const report = buildTimingReport([500]);
    expect(report.hits).toBe(0);
    expect(report.matched).toBe(0);
    expect(report.total).toBe(1);
    expect(report.meanAbsDeltaMs).toBe(500);
    expect(report.p90AbsDeltaMs).toBe(500);
  });

  it('нечисловые смещения не попадают в отчёт', () => {
    const report = buildTimingReport([Number.NaN, 10, Number.POSITIVE_INFINITY]);
    expect(report.total).toBe(1);
    expect(report.hits).toBe(1);
  });
});
