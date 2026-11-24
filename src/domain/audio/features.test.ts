import { describe, expect, it } from 'vitest';

import {
  estimateBreath,
  estimateVibrato,
  normalizeCentroid,
  normalizeLevel,
} from '~/domain/audio/features';
import type { VibratoSample } from '~/domain/audio/features';
import type { LevelFrame } from '~/domain/audio/types';

const level = (rms: number, highFreqRatio: number, atMs = 0): LevelFrame => ({
  rms,
  centroidHz: 1000,
  highFreqRatio,
  timestampMs: atMs,
});

/**
 * Синтетическое вибрато: синус известной частоты в MIDI.
 *
 * Тесты не должны зависеть от микрофона: сигнал собирается руками, а
 * «запись» не воспроизводится из-за разных устройств и комнат.
 */
const vibrato = (
  hz: number,
  amplitudeMidi: number,
  frames: number,
  stepMs: number,
): VibratoSample[] => {
  const samples: VibratoSample[] = [];
  for (let i = 0; i <= frames; i += 1) {
    const atMs = i * stepMs;
    const midi = 60 + amplitudeMidi * Math.sin((2 * Math.PI * hz * atMs) / 1000);
    samples.push({ midi, atMs });
  }
  return samples;
};

describe('estimateVibrato', () => {
  it('ровный тон даёт ноль глубины и ноль частоты', () => {
    const flat: VibratoSample[] = [
      { midi: 60, atMs: 0 },
      { midi: 60, atMs: 100 },
      { midi: 60, atMs: 200 },
      { midi: 60, atMs: 300 },
      { midi: 60, atMs: 400 },
    ];

    const estimate = estimateVibrato(flat);
    expect(estimate.depthCents).toBe(0);
    expect(estimate.rateHz).toBe(0);
  });

  it('пустая и короткая история дают ноль', () => {
    expect(estimateVibrato([])).toEqual({ depthCents: 0, rateHz: 0 });
    expect(estimateVibrato([{ midi: 61.5, atMs: 0 }])).toEqual({ depthCents: 0, rateHz: 0 });
    // История короче окна в 300 мс: частоту оценивать не по чему.
    expect(estimateVibrato(vibrato(5, 0.3, 5, 20))).toEqual({ depthCents: 0, rateHz: 0 });
  });

  it('синус 5 Гц даёт частоту около 5 Гц', () => {
    // 51 замер с шагом 20 мс — ровно секунда, в ней 5 полных колебаний:
    // пять переходов снизу вверх → 5 Гц.
    const estimate = estimateVibrato(vibrato(5, 0.3, 50, 20));

    expect(estimate.rateHz).toBeGreaterThan(4.5);
    expect(estimate.rateHz).toBeLessThan(5.5);
  });

  it('синус 3 Гц даёт частоту около 3 Гц', () => {
    const estimate = estimateVibrato(vibrato(3, 0.3, 100, 20));

    expect(estimate.rateHz).toBeGreaterThan(2.8);
    expect(estimate.rateHz).toBeLessThan(3.4);
  });

  it('глубина синуса считается в центах', () => {
    // Амплитуда 0.3 MIDI = ±30 центов; разброс (стандартное отклонение)
    // синуса при 10 замерах на период — 0.3·0.707 ≈ 0.212 MIDI = 21.2 цента.
    const estimate = estimateVibrato(vibrato(5, 0.3, 50, 20));

    expect(estimate.depthCents).toBeGreaterThan(20.5);
    expect(estimate.depthCents).toBeLessThan(21.5);
  });

  it('частота вне правдоподобного диапазона не выдаётся', () => {
    // 20 Гц — это не вибрато, а шум детектора.
    const estimate = estimateVibrato(vibrato(20, 0.3, 50, 20));

    expect(estimate.rateHz).toBe(0);
  });

  it('частота меряется с точностью лучше герца', () => {
    // Полторы и две с половиной герца отличаются от пяти на пол-герца и на
    // ноль. Раньше частота считалась как «переходы ÷ окно», то есть
    // квантовалась шагом 1 Гц: 4,5 Гц читались бы как 4, а 5,5 — как 5.
    const half = estimateVibrato(vibrato(4.5, 0.3, 50, 20));
    const twoHalf = estimateVibrato(vibrato(5.5, 0.3, 50, 20));

    expect(half.rateHz).toBeGreaterThan(4.35);
    expect(half.rateHz).toBeLessThan(4.65);
    expect(twoHalf.rateHz).toBeGreaterThan(5.35);
    expect(twoHalf.rateHz).toBeLessThan(5.65);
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

  it('отклик не зависит от частоты кадров', () => {
    // Тот же вдох: 400 мс тишины, потом вдох. Смотрим значение через 100 мс
    // после начала вдоха — в этот момент окно ещё наполовину тихое, и
    // разница в частоте кадров была бы видна.
    const after100Ms = (stepMs: number): number => {
      const frames: LevelFrame[] = [];
      for (let atMs = 0; atMs <= 500; atMs += stepMs) {
        frames.push(level(0.2, atMs < 400 ? 0.02 : 0.9, atMs));
      }
      return estimateBreath(frames);
    };

    const fast = after100Ms(1000 / 60);
    const slow = after100Ms(1000 / 30);

    expect(fast).toBeGreaterThan(0.02);
    expect(Math.abs(fast - slow)).toBeLessThan(0.05);
  });
});

describe('normalizeCentroid', () => {
  it('нижняя граница — 0, верхняя — 1', () => {
    expect(normalizeCentroid(200, 200, 2000)).toBe(0);
    expect(normalizeCentroid(2000, 200, 2000)).toBe(1);
  });

  it('середина диапазона — 0.5', () => {
    // Середина логарифмической шкалы — геометрическое среднее, а не
    // арифметическое: 632 Гц, а не 1100.
    expect(normalizeCentroid(Math.sqrt(200 * 2000), 200, 2000)).toBeCloseTo(0.5, 6);
  });

  it('октавы равны по шкале: частота слышится логарифмически', () => {
    const first = normalizeCentroid(400, 200, 2000) - normalizeCentroid(200, 200, 2000);
    const second = normalizeCentroid(800, 200, 2000) - normalizeCentroid(400, 200, 2000);
    const third = normalizeCentroid(1600, 200, 2000) - normalizeCentroid(800, 200, 2000);

    expect(second).toBeCloseTo(first, 6);
    expect(third).toBeCloseTo(first, 6);
  });

  it('вне диапазона зажимается в границы', () => {
    expect(normalizeCentroid(50, 200, 2000)).toBe(0);
    expect(normalizeCentroid(5000, 200, 2000)).toBe(1);
  });

  it('вырожденный диапазон даёт 0.5: тембр не определён', () => {
    expect(normalizeCentroid(1000, 2000, 2000)).toBe(0.5);
    expect(normalizeCentroid(1000, 2000, 1000)).toBe(0.5);
  });

  it('нечисловой центроид не ломает шкалу', () => {
    expect(normalizeCentroid(Number.NaN, 200, 2000)).toBe(0);
    expect(normalizeCentroid(0, 200, 2000)).toBe(0);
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
