import { describe, expect, it } from 'vitest';

import {
  estimateBreath,
  estimateVibrato,
  normalizeCentroid,
  normalizeLevel,
} from '~/domain/audio/features';
import type { LevelFrame } from '~/domain/audio/types';

const level = (rms: number, highFreqRatio: number, atMs = 0): LevelFrame => ({
  rms,
  centroidHz: 1000,
  highFreqRatio,
  timestampMs: atMs,
});

describe('estimateVibrato', () => {
  it('ровный тон даёт ноль', () => {
    expect(estimateVibrato([60, 60, 60, 60])).toBe(0);
  });

  it('дрожащий тон даёт ненулевой разброс в центах', () => {
    const vibrato = estimateVibrato([60, 60.5, 60, 60.5]);

    expect(vibrato).toBeGreaterThan(0);
    expect(vibrato).toBeCloseTo(25, 6);
  });

  it('пустая и одноточечная история дают ноль', () => {
    expect(estimateVibrato([])).toBe(0);
    expect(estimateVibrato([61.5])).toBe(0);
  });
});

describe('estimateBreath', () => {
  it('растёт с долей высокочастотной энергии', () => {
    const whistle = estimateBreath([level(0.2, 0.05), level(0.2, 0.05, 20)]);
    const breath = estimateBreath([level(0.2, 0.9), level(0.2, 0.9, 20)]);

    expect(breath).toBeGreaterThan(whistle);
    expect(whistle).toBeGreaterThanOrEqual(0);
    expect(breath).toBeLessThanOrEqual(1);
  });

  it('пустой поток даёт ноль', () => {
    expect(estimateBreath([])).toBe(0);
  });

  it('сглаживает одиночный шорох: кадр не вспыхивает как вдох', () => {
    const quiet = [level(0.2, 0.02), level(0.2, 0.02, 20)];
    const single = estimateBreath([...quiet, level(0.2, 1, 40)]);
    const steady = estimateBreath([
      ...quiet,
      level(0.2, 1, 40),
      level(0.2, 1, 60),
      level(0.2, 1, 80),
      level(0.2, 1, 100),
    ]);

    expect(single).toBeLessThan(steady);
    expect(single).toBeLessThan(0.5);
  });
});

describe('normalizeCentroid', () => {
  it('нижняя граница — 0, верхняя — 1', () => {
    expect(normalizeCentroid(200, 200, 2000)).toBe(0);
    expect(normalizeCentroid(2000, 200, 2000)).toBe(1);
  });

  it('середина диапазона — 0.5', () => {
    expect(normalizeCentroid(1100, 200, 2000)).toBeCloseTo(0.5, 6);
  });

  it('вне диапазона зажимается в границы', () => {
    expect(normalizeCentroid(50, 200, 2000)).toBe(0);
    expect(normalizeCentroid(5000, 200, 2000)).toBe(1);
  });

  it('вырожденный диапазон даёт 0.5: тембр не определён', () => {
    expect(normalizeCentroid(1000, 2000, 2000)).toBe(0.5);
    expect(normalizeCentroid(1000, 2000, 1000)).toBe(0.5);
  });
});

describe('normalizeLevel', () => {
  it('тишина — ноль, полная громкость — единица', () => {
    expect(normalizeLevel(0)).toBe(0);
    expect(normalizeLevel(1)).toBe(1);
  });

  it('монотонна по амплитуде', () => {
    const levels = [0.001, 0.01, 0.05, 0.1, 0.3, 0.6, 1];
    const normalized = levels.map((rms) => normalizeLevel(rms));

    for (let i = 1; i < normalized.length; i += 1) {
      expect(normalized[i]).toBeGreaterThan(normalized[i - 1] ?? 0);
    }
    for (const value of normalized) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(1);
    }
  });

  it('уровень ниже порога шума остаётся нулём', () => {
    expect(normalizeLevel(0.0001)).toBe(0);
  });
});
