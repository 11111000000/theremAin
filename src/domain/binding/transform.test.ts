import { describe, expect, it } from 'vitest';

import type { Transform } from '~/domain/binding/types';
import { applyTransform, normalizeAxis } from '~/domain/binding/transform';

/** Биполярный диапазон канала: как его объявляет адаптер. */
const bipolar = { min: -1, max: 1 } as const;

/** Трансформация с явными значениями: тест считает руками, а не «как вышло». */
const makeTransform = (overrides: {
  readonly invert?: boolean;
  readonly curve?: Transform['curve'];
  readonly deadzone?: number;
  readonly gain?: number;
  readonly clamp?: boolean;
} = {}): Transform => ({
  invert: overrides.invert ?? false,
  curve: overrides.curve ?? 'linear',
  deadzone: overrides.deadzone ?? 0,
  gain: overrides.gain ?? 1,
  clamp: overrides.clamp ?? true,
});

describe('normalizeAxis', () => {
  it('оставляет форму 0…1 как есть, когда диапазон неизвестен', () => {
    expect(normalizeAxis(0)).toBe(0);
    expect(normalizeAxis(0.25)).toBe(0.25);
    expect(normalizeAxis(0.5)).toBe(0.5);
    expect(normalizeAxis(1)).toBe(1);
  });

  it('переводит биполярный диапазон −1…1 в 0…1 честно: ноль → 0.5', () => {
    expect(normalizeAxis(-1, bipolar)).toBe(0);
    expect(normalizeAxis(-0.5, bipolar)).toBeCloseTo(0.25, 12);
    expect(normalizeAxis(0, bipolar)).toBeCloseTo(0.5, 12);
    expect(normalizeAxis(0.5, bipolar)).toBeCloseTo(0.75, 12);
    expect(normalizeAxis(1, bipolar)).toBe(1);
  });

  it('обрезает значение вне диапазона канала', () => {
    expect(normalizeAxis(5, bipolar)).toBe(1);
    expect(normalizeAxis(1.5, bipolar)).toBe(1);
    expect(normalizeAxis(-5, bipolar)).toBe(0);
    expect(normalizeAxis(-1.5, bipolar)).toBe(0);
  });

  it('считает диапазон с max ≤ min неизвестным и не ломает расчёт', () => {
    // Диапазон вырожденный: значение берётся как уже приведённое к 0…1.
    expect(normalizeAxis(0.5, { min: 1, max: 1 })).toBe(0.5);
    expect(normalizeAxis(2, { min: 1, max: 1 })).toBe(1);
    expect(normalizeAxis(-1, { min: 1, max: 1 })).toBe(0);
    // Перевёрнутый диапазон — тоже «неизвестный», а не отрицательная шкала.
    expect(normalizeAxis(0.5, { min: 2, max: 1 })).toBe(0.5);
  });

  it('с диапазоном и без диапазона значение 0 трактуется по-разному', () => {
    // Без диапазона ноль — низ шкалы; с биполярным диапазоном — её центр.
    expect(normalizeAxis(0)).toBe(0);
    expect(normalizeAxis(0, bipolar)).toBeCloseTo(0.5, 12);
  });

  it('не выпускает NaN и бесконечности', () => {
    expect(normalizeAxis(Number.NaN)).toBe(0);
    expect(normalizeAxis(Number.NaN, bipolar)).toBe(0);
    expect(normalizeAxis(Number.POSITIVE_INFINITY)).toBe(1);
    expect(normalizeAxis(Number.POSITIVE_INFINITY, bipolar)).toBe(1);
    expect(normalizeAxis(Number.NEGATIVE_INFINITY)).toBe(0);
    expect(normalizeAxis(Number.NEGATIVE_INFINITY, bipolar)).toBe(0);
  });
});

describe('applyTransform', () => {
  it('соблюдает порядок: инверсия → кривая → deadzone → gain → clamp', () => {
    // Ступени по одному: каждая следующая операция опирается на результат
    // предыдущей, поэтому числа считаются руками.
    // 0.3 → инверсия 0.7
    expect(
      applyTransform(0.3, makeTransform({ invert: true })),
    ).toBeCloseTo(0.7, 12);
    // 0.7 → exp 0.49
    expect(
      applyTransform(0.3, makeTransform({ invert: true, curve: 'exp' })),
    ).toBeCloseTo(0.49, 12);
    // 0.49 → deadzone 0.2: (0.49 − 0.2) / 0.8 = 0.3625
    expect(
      applyTransform(0.3, makeTransform({ invert: true, curve: 'exp', deadzone: 0.2 })),
    ).toBeCloseTo(0.3625, 12);
    // 0.3625 → gain 2 → 0.725 → clamp не меняет.
    expect(
      applyTransform(
        0.3,
        makeTransform({ invert: true, curve: 'exp', deadzone: 0.2, gain: 2 }),
      ),
    ).toBeCloseTo(0.725, 12);
  });

  it('инверсия переворачивает ось', () => {
    const inverted = makeTransform({ invert: true });
    expect(applyTransform(0.25, inverted)).toBeCloseTo(0.75, 12);
    expect(applyTransform(0, inverted)).toBeCloseTo(1, 12);
    expect(applyTransform(1, inverted)).toBeCloseTo(0, 12);
  });

  it('deadzone обнуляет тихое значение и не срезает верх шкалы', () => {
    const withDeadzone = makeTransform({ deadzone: 0.25 });

    // Ниже порога — тишина.
    expect(applyTransform(0.2, withDeadzone)).toBe(0);
    // Ровно на пороге — тоже тишина (порог включается в зону).
    expect(applyTransform(0.25, withDeadzone)).toBe(0);
    // Верх шкалы остаётся единицей: иначе до конца шкалы не добраться.
    expect(applyTransform(1, withDeadzone)).toBeCloseTo(1, 12);
    // Середина пересчитывается, а не вычитается: (0.5 − 0.25) / 0.75.
    expect(applyTransform(0.5, withDeadzone)).toBeCloseTo(1 / 3, 12);

    // Нулевая мёртвая зона — тождество.
    expect(applyTransform(0.37, makeTransform({ deadzone: 0 }))).toBeCloseTo(0.37, 12);
  });

  it('кривые монотонны и сохраняют края шкалы', () => {
    const samples = [0, 0.25, 0.5, 0.75, 1];

    for (const curve of ['linear', 'exp', 'log'] as const) {
      const transform = makeTransform({ curve });
      expect(applyTransform(0, transform)).toBeCloseTo(0, 12);
      expect(applyTransform(1, transform)).toBeCloseTo(1, 12);

      // Строго возрастает: значит, положение мышцы читается однозначно.
      let previous = -Infinity;
      for (const sample of samples) {
        const current = applyTransform(sample, transform);
        expect(current).toBeGreaterThan(previous);
        previous = current;
      }
    }

    expect(applyTransform(0.5, makeTransform({ curve: 'exp' }))).toBeCloseTo(0.25, 12);
    expect(applyTransform(0.5, makeTransform({ curve: 'log' }))).toBeCloseTo(Math.SQRT1_2, 12);
  });

  it('clamp=true обрезает перелёт, clamp=false пропускает', () => {
    const overshoot = { gain: 2 };

    expect(applyTransform(0.8, makeTransform({ ...overshoot, clamp: true }))).toBe(1);
    expect(applyTransform(0.8, makeTransform({ ...overshoot, clamp: false }))).toBeCloseTo(1.6, 12);
    // Единица шкалы при усилении тоже перелетает.
    expect(applyTransform(1, makeTransform({ ...overshoot, clamp: false }))).toBeCloseTo(2, 12);
  });

  it('выбитые из диапазона deadzone и gain не ломают расчёт', () => {
    const broken = makeTransform({ deadzone: 0.9, gain: -1, clamp: false });
    const result = applyTransform(0.75, broken);

    expect(Number.isFinite(result)).toBe(true);
    expect(Number.isNaN(result)).toBe(false);
    // deadzone приведён к 0.5: верх шкалы не съеден даже выбитым значением.
    expect(applyTransform(1, makeTransform({ deadzone: 0.9 }))).toBeCloseTo(1, 12);
    // Отрицательное усиление приведено к нулю, а не перевернуло знак.
    expect(applyTransform(0.75, makeTransform({ gain: -1 }))).toBe(0);
    // Усиление выше 4 приведено к 4.
    expect(applyTransform(1, makeTransform({ gain: 10, clamp: false }))).toBeCloseTo(4, 12);
  });

  it('не выпускает NaN на нечисловом значении', () => {
    expect(applyTransform(Number.NaN, makeTransform())).toBe(0);
  });
});
