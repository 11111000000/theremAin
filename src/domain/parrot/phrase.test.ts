import { describe, expect, it } from 'vitest';

import { ATTEMPT_PASS_RATIO, PHRASE_BEATS, PHRASE_HITS, generatePhrase, gradeAttempt } from '~/domain/parrot/phrase';
import { DEFAULT_GRID } from '~/domain/pattern/loop';

describe('generatePhrase', () => {
  it('один seed — одна фраза', () => {
    expect(generatePhrase(42)).toEqual(generatePhrase(42));
  });

  it('разные seed — разные фразы (генератор живой)', () => {
    const phrases = new Set(Array.from({ length: 20 }, (_, i) => JSON.stringify(generatePhrase(i))));
    expect(phrases.size).toBeGreaterThan(1);
  });

  it('фраза: 8 долей, 6 ударов, первая доля всегда ударная', () => {
    for (let seed = 0; seed < 30; seed += 1) {
      const phrase = generatePhrase(seed);
      expect(phrase.beats).toBe(PHRASE_BEATS);
      expect(phrase.steps).toHaveLength(PHRASE_HITS);
      expect(phrase.steps[0]).toBe(0);
      expect(new Set(phrase.steps).size).toBe(PHRASE_HITS);
      // Шаги лежат в пределах 8 долей по 4 шага.
      expect(phrase.steps.every((step) => step >= 0 && step < PHRASE_BEATS * 4)).toBe(true);
    }
  });
});

describe('gradeAttempt', () => {
  const phrase = generatePhrase(7);
  // 120 BPM, 1/16 → шаг 125 мс. Время первой доли попытки — 1000.
  const BASE = 1000;
  const stepMs = 125;
  const timesOf = (...indices: number[]): number[] => indices.map((i) => BASE + phrase.steps[i]! * stepMs);

  it('точное повторение — все доли, все tight', () => {
    const report = gradeAttempt(phrase, DEFAULT_GRID, BASE, timesOf(0, 1, 2, 3, 4, 5));
    expect(report?.matchedBeats).toBe(6);
    expect(report?.passed).toBe(true);
    expect(report?.byVerdict.tight).toBe(6);
  });

  it('опоздание на 60 мс — доли совпали, вердикт late', () => {
    const report = gradeAttempt(phrase, DEFAULT_GRID, BASE, timesOf(0, 1, 2, 3, 4, 5).map((t) => t + 60));
    expect(report?.matchedBeats).toBe(6);
    expect(report?.byVerdict.late).toBe(6);
    expect(report?.passed).toBe(true);
  });

  it('две доли пропущены — 4/6, попытка не сдана (порог 80 %)', () => {
    const report = gradeAttempt(phrase, DEFAULT_GRID, BASE, timesOf(0, 1, 2, 3));
    expect(report?.matchedBeats).toBe(4);
    expect(report?.expectedBeats).toBe(6);
    expect(report?.passed).toBe(false);
    expect(ATTEMPT_PASS_RATIO).toBe(0.8);
  });

  it('один удар игрока закрывает только одну долю', () => {
    const triple = timesOf(0)[0]!;
    // Все удары — в первую долю: остальные остаются пропущенными.
    const report = gradeAttempt(phrase, DEFAULT_GRID, BASE, [triple, triple + 5, triple + 10]);
    expect(report?.matchedBeats).toBe(1);
  });

  it('удары вне окна сетки не совпадают', () => {
    const report = gradeAttempt(phrase, DEFAULT_GRID, BASE, timesOf(0, 1).map((t) => t + 200));
    expect(report?.matchedBeats).toBe(0);
    expect(report?.passed).toBe(false);
  });

  it('нечисловое базовое время — null', () => {
    expect(gradeAttempt(phrase, DEFAULT_GRID, Number.NaN, timesOf(0))).toBeNull();
  });
});
