import { IN_GRID_WINDOW_MS } from '~/domain/grid/quantize';
import type { TapScore, TimingReport, TimingVerdict } from '~/domain/timing/types';

/**
 * Оценка попадания в ритм.
 *
 * Окна подобраны так, чтобы вердикт зависел от ощущения человека, а не от
 * математики: 35 мс — «уверен, что попал», 70 мс — «близко, но слышно», дальше
 * — «мимо» (docs/POSTANOVKA.md §8.4).
 *
 * Два понятия живут рядом и не путаются:
 *  - **попадание** (`hits`) — точность: |Δ| ≤ 70 мс;
 *  - **попадание в сетку** (`matched`) — лежит ли удар рядом с шагом: |Δ| ≤
 *    100 мс (окно сетки, docs/POSTANOVKA.md §8.3). Удар на 90 мс — «мимо по
 *    точности», но всё равно «в сетке».
 */

/** Окно «точно»: |Δ| ≤ 35 мс → `tight`. */
export const TIGHT_WINDOW_MS = 35;

/** Окно «близко»: |Δ| ≤ 70 мс → `early`/`late`. */
export const NEAR_WINDOW_MS = 70;

/**
 * Окно «в сетке»: |Δ| ≤ 100 мс.
 *
 * Взято из модуля сетки, а не продублировано: «вне сетки» — это понятие
 * сетки, и два числа в разных местах рано или поздно разойдутся.
 */
export const GRID_WINDOW_MS = IN_GRID_WINDOW_MS;

/**
 * 90-й перцентиль по методу ближайшего ранга.
 *
 * Метод ближайшего ранга, а не интерполяция: он не выдаёт значение, которого
 * не было в измерениях, — «p90 ошибки» должен оставаться настоящей ошибкой,
 * а не дробью между двумя.
 */
const percentile = (sorted: readonly number[], fraction: number): number => {
  if (sorted.length === 0) return 0;
  const rank = Math.ceil(fraction * sorted.length);
  const index = Math.min(sorted.length - 1, Math.max(0, rank - 1));
  return sorted[index] ?? 0;
};

/**
 * Вердикт одного нажатия по его смещению от шага сетки.
 *
 * Нечисловое смещение — технический брак: такое нажатие считается промахом с
 * нулевой измеренной ошибкой, чтобы в отчёте не появлялось NaN.
 */
export const gradeTap = (deltaMs: number): TapScore => {
  if (!Number.isFinite(deltaMs)) {
    return { verdict: 'off', deltaMs: 0 };
  }
  const abs = Math.abs(deltaMs);
  if (abs <= TIGHT_WINDOW_MS) {
    return { verdict: 'tight', deltaMs };
  }
  if (abs <= NEAR_WINDOW_MS) {
    // Знак и есть разница между «раньше» и «позже»: Δ < 0 — спешка.
    return { verdict: deltaMs < 0 ? 'early' : 'late', deltaMs };
  }
  return { verdict: 'off', deltaMs };
};

/**
 * Сводный отчёт по серии нажатий.
 *
 * Нажатия с нечисловым смещением в отчёт не попадают: это не нажатие, а
 * испорченное событие, и учитывать его в «сколько всего нажатий» значило бы
 * врать.
 */
export const buildTimingReport = (deltasMs: readonly number[]): TimingReport => {
  const byVerdict: Record<TimingVerdict, number> = {
    early: 0,
    tight: 0,
    late: 0,
    off: 0,
  };

  const absDeltas: number[] = [];
  let hits = 0;
  let matched = 0;
  let streak = 0;
  let bestStreak = 0;
  let absSum = 0;

  for (const delta of deltasMs) {
    if (!Number.isFinite(delta)) continue;
    const { verdict } = gradeTap(delta);
    byVerdict[verdict] += 1;
    const abs = Math.abs(delta);
    absDeltas.push(abs);
    absSum += abs;
    if (verdict !== 'off') {
      hits += 1;
      streak += 1;
      if (streak > bestStreak) bestStreak = streak;
    } else {
      // Серия прервалась: следующее попадание начнёт новую.
      streak = 0;
    }
    if (abs <= GRID_WINDOW_MS) matched += 1;
  }

  const total = absDeltas.length;
  const sorted = [...absDeltas].sort((a, b) => a - b);

  return {
    hits,
    matched,
    total,
    hitRate: total > 0 ? hits / total : 0,
    meanAbsDeltaMs: total > 0 ? absSum / total : 0,
    p90AbsDeltaMs: percentile(sorted, 0.9),
    bestStreak,
    byVerdict,
  };
};
