import { describe, expect, it } from 'vitest';

import { quantizeToStep, stepDurationMs, stepTimeMs } from '~/domain/grid/quantize';
import type { GridSpec, QuantizeResult } from '~/domain/grid/types';

/**
 * Сетка 120 BPM, шестнадцатые: шаг 125 мс, 16 шагов на такт.
 */
const SPEC_120: GridSpec = {
  bpm: 120,
  beatsPerBar: 4,
  subdivision: 4,
  swing: 0,
  offsetMs: 0,
};

/**
 * Та же сетка, но целыми долями: шаг 500 мс. Грубая сетка нужна, чтобы
 * проверить границу окна в 100 мс — на шестнадцатых ближайший шаг всегда
 * не дальше 62.5 мс, и «мимо сетки» там невозможно.
 */
const SPEC_COARSE: GridSpec = {
  bpm: 120,
  beatsPerBar: 4,
  subdivision: 1,
  swing: 0,
  offsetMs: 0,
};

/**
 * Квантование с проверкой: результат обязан существовать.
 *
 * Отдельная функция, а не `!` в каждом месте: пустой результат — это
 * ошибка самого теста, и падать надо здесь, с понятным сообщением.
 */
const quantize = (timeMs: number, spec: GridSpec): QuantizeResult => {
  const result = quantizeToStep(timeMs, spec);
  if (result === null) {
    throw new Error(`квантование вернуло null для времени ${String(timeMs)}`);
  }
  return result;
};

describe('stepDurationMs', () => {
  it('считает длину шага: 120 BPM и шестнадцатые → 125 мс', () => {
    expect(stepDurationMs(SPEC_120)).toBe(125);
  });

  it('вырожденный темп не даёт NaN и бесконечности', () => {
    const duration = stepDurationMs({ ...SPEC_120, bpm: 0 });
    expect(Number.isFinite(duration)).toBe(true);
    // Подставляется проектная сетка 120 BPM / 1/16.
    expect(duration).toBe(125);
  });

  it('вырожденное подделение не даёт NaN', () => {
    const duration = stepDurationMs({ ...SPEC_120, subdivision: 0 });
    expect(Number.isFinite(duration)).toBe(true);
    expect(duration).toBe(125);
  });

  it('нечисловой темп не даёт NaN', () => {
    const duration = stepDurationMs({ ...SPEC_120, bpm: Number.NaN });
    expect(Number.isFinite(duration)).toBe(true);
  });
});

describe('stepTimeMs', () => {
  it('свинг сдвигает нечётный шаг вперёд и не трогает чётный', () => {
    const swingSpec: GridSpec = { ...SPEC_120, swing: 0.5 };
    expect(stepTimeMs(swingSpec, 0)).toBe(0);
    // Нечётный шаг: 125 мс + 0.5 шага (62.5 мс) → 187.5 мс.
    expect(stepTimeMs(swingSpec, 1)).toBe(187.5);
    // Чётный шаг остаётся на месте.
    expect(stepTimeMs(swingSpec, 2)).toBe(250);
    expect(stepTimeMs(swingSpec, 3)).toBe(437.5);
  });

  it('при нулевом свинге сетка ровная', () => {
    expect(stepTimeMs(SPEC_120, 1)).toBe(125);
    expect(stepTimeMs(SPEC_120, 2)).toBe(250);
  });

  it('offset сдвигает всю сетку', () => {
    const offsetSpec: GridSpec = { ...SPEC_120, offsetMs: 30 };
    expect(stepTimeMs(offsetSpec, 0)).toBe(30);
    expect(stepTimeMs(offsetSpec, 1)).toBe(155);
  });
});

describe('quantizeToStep', () => {
  it('ровно на шаге: смещение нулевое', () => {
    const result = quantize(250, SPEC_120);
    expect(result.step.index).toBe(2);
    expect(result.deltaMs).toBe(0);
    expect(result.inGrid).toBe(true);
  });

  it('до шага: смещение отрицательное', () => {
    const result = quantize(200, SPEC_120);
    expect(result.step.index).toBe(2);
    expect(result.deltaMs).toBe(-50);
  });

  it('после шага: смещение положительное', () => {
    const result = quantize(300, SPEC_120);
    expect(result.step.index).toBe(2);
    expect(result.deltaMs).toBe(50);
  });

  it('inGrid верно на границе 100 мс и неверно за ней', () => {
    expect(quantize(100, SPEC_COARSE).inGrid).toBe(true);
    expect(quantize(100, SPEC_COARSE).deltaMs).toBe(100);
    expect(quantize(100.001, SPEC_COARSE).inGrid).toBe(false);
  });

  it('удар вне сетки не считается попаданием', () => {
    const result = quantize(250, SPEC_COARSE);
    expect(result.inGrid).toBe(false);
    expect(Math.abs(result.deltaMs)).toBeGreaterThan(100);
  });

  it('сетка периодична: шаг за пределами такта ищется по модулю', () => {
    const result = quantize(2000, SPEC_120);
    expect(result.step.index).toBe(16);
    expect(result.step.bar).toBe(1);
    expect(result.step.beat).toBe(0);
    expect(result.step.step).toBe(0);
    expect(result.deltaMs).toBe(0);
  });

  it('координаты шага внутри такта', () => {
    const result = quantize(625, SPEC_120);
    expect(result.step.index).toBe(5);
    expect(result.step.bar).toBe(0);
    expect(result.step.beat).toBe(1);
    expect(result.step.step).toBe(1);
  });

  it('отрицательное время даёт отрицательный индекс', () => {
    // Шаги: … -250 (№ -2), -125 (№ -1), 0 (№ 0). К -200 ближе -250.
    const result = quantize(-200, SPEC_120);
    expect(result.step.index).toBe(-2);
    expect(result.deltaMs).toBe(50);
    expect(result.step.bar).toBe(-1);

    // Ближе к -125 — уже другой шаг, тоже с отрицательным номером.
    const nearer = quantize(-130, SPEC_120);
    expect(nearer.step.index).toBe(-1);
    expect(nearer.deltaMs).toBe(-5);
  });

  it('квантование учитывает свинг', () => {
    const swingSpec: GridSpec = { ...SPEC_120, swing: 0.5 };
    const result = quantize(187.5, swingSpec);
    expect(result.step.index).toBe(1);
    expect(result.deltaMs).toBe(0);
  });

  it('поиск ближайшего шага не промахивается через свинг', () => {
    const swingSpec: GridSpec = { ...SPEC_120, swing: 0.5 };
    const result = quantize(400, swingSpec);
    // Шаги: 0, 187.5, 250, 437.5, 500 — ближайший к 400 это 437.5 (шаг 3).
    expect(result.step.index).toBe(3);
    expect(result.deltaMs).toBe(-37.5);
  });

  it('вырожденный темп не ломает квантование', () => {
    const result = quantize(1000, { ...SPEC_120, bpm: 0 });
    expect(Number.isFinite(result.deltaMs)).toBe(true);
    expect(Number.isFinite(result.step.timeMs)).toBe(true);
    expect(Number.isFinite(result.step.index)).toBe(true);
    expect(typeof result.inGrid).toBe('boolean');
  });

  it('нечисловое время не превращается в попадание на нулевой шаг', () => {
    // Раньше NaN молча давал «шаг 0, delta 0, inGrid true» — испорченное
    // событие выглядело как идеальное попадание.
    expect(quantizeToStep(Number.NaN, SPEC_120)).toBeNull();
    expect(quantizeToStep(Number.POSITIVE_INFINITY, SPEC_120)).toBeNull();
    expect(quantizeToStep(Number.NEGATIVE_INFINITY, SPEC_120)).toBeNull();
  });

  it('свинг ограничен 0.6', () => {
    // §8.3: свинг 0…0.6. Значение выше предела обрезается, а не ломает сетку.
    const clamped: GridSpec = { ...SPEC_120, swing: 5 };
    expect(stepTimeMs(clamped, 1)).toBe(stepTimeMs({ ...SPEC_120, swing: 0.6 }, 1));
    // Нечётный шаг сдвинут на 0.6 шага = 75 мс → 200 мс.
    expect(stepTimeMs(clamped, 1)).toBe(200);
  });
});
