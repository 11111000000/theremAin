import type { TapScore, TimingReport, TimingVerdict } from '~/domain/timing/types';

/**
 * Оценка попадания в ритм.
 *
 * Окна подобраны так, чтобы вердикт зависел от ощущения человека, а не от
 * математики: 35 мс — «уверен, что попал», 70 мс — «близко, но слышно опоздание»,
 * 120 мс — «уже скорее мимо, чем попадание» (docs/POSTANOVKA.md §8.4).
 */

/** Окно «точно»: |Δ| ≤ 35 мс → `perfect`. */
export const TIGHT_WINDOW_MS = 35;

/** Окно «близко»: |Δ| ≤ 70 мс → `good`. */
export const NEAR_WINDOW_MS = 70;

/** Окно «мимо, но в нём»: |Δ| ≤ 120 мс → `loose`. */
export const LOOSE_WINDOW_MS = 120;

/** Вес вердикта в итоговой оценке 0…100. */
const VERDICT_WEIGHT: Record<TimingVerdict, number> = {
  perfect: 100,
  good: 70,
  loose: 40,
  miss: 0,
};

/**
 * Вердикт одного нажатия по его смещению от шага сетки.
 *
 * Знак смещения на вердикт не влияет: спешка и опоздание — одна и та же
 * точность, а «раньше»/«позже» — это уже про стиль игры, а не про меткость.
 *
 * Нечисловое смещение — технический брак: такой удар считается промахом с
 * нулевой измеренной ошибкой, чтобы в отчёте не появлялось NaN.
 */
export const gradeTap = (deltaMs: number): TapScore => {
  if (!Number.isFinite(deltaMs)) {
    return { verdict: 'miss', deltaMs: 0 };
  }
  const abs = Math.abs(deltaMs);
  const verdict: TimingVerdict =
    abs <= TIGHT_WINDOW_MS
      ? 'perfect'
      : abs <= NEAR_WINDOW_MS
        ? 'good'
        : abs <= LOOSE_WINDOW_MS
          ? 'loose'
          : 'miss';
  return { verdict, deltaMs };
};

/**
 * Сводный отчёт по серии нажатий.
 *
 * Оценка — средний вес вердиктов: попадание в «точное» окно стоит 100,
 * «промах» — 0. Среднее, а не сумма, потому что отчёт читают как «насколько
 * хорошо в целом», независимо от длины серии.
 *
 * Нажатия с нечисловым смещением в отчёт не попадают: это не нажатие, а
 * испорченное событие, и учитывать его в «сколько всего нажатий» значило бы
 * врать.
 */
export const buildTimingReport = (deltasMs: readonly number[]): TimingReport => {
  const byVerdict: Record<TimingVerdict, number> = {
    perfect: 0,
    good: 0,
    loose: 0,
    miss: 0,
  };

  let total = 0;
  let hits = 0;
  let weightSum = 0;
  let absSum = 0;

  for (const delta of deltasMs) {
    if (!Number.isFinite(delta)) continue;
    const { verdict } = gradeTap(delta);
    byVerdict[verdict] += 1;
    total += 1;
    weightSum += VERDICT_WEIGHT[verdict];
    absSum += Math.abs(delta);
    if (verdict !== 'miss') hits += 1;
  }

  return {
    score: total > 0 ? Math.round(weightSum / total) : 0,
    hits,
    total,
    averageDeltaMs: total > 0 ? absSum / total : 0,
    byVerdict,
  };
};
