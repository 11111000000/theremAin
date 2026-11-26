import { stepDurationMs } from '~/domain/grid/quantize';
import type { GridSpec } from '~/domain/grid/types';
import type { TimingReport } from '~/domain/timing/types';
import { buildTimingReport } from '~/domain/timing/grade';

/**
 * Фраза «Повторяй» и оценка попытки (FR-06, FR-09).
 *
 * Фраза — 8 долей, на части из которых стоят удары. Эталон задаётся в
 * ШАГАХ сетки, а не во времени: одно и то же «what» играется в любом
 * темпе, и попытка игрока сверяется с ним по сетке, а не по миллисекундам
 * демонстрации.
 *
 * Генератор — детерминированный LCG от seed: домену запрещён
 * Math.random (два прогона с одним seed обязаны дать одну фразу, иначе
 * тесты и воспроизведение бага невозможны).
 */

/** Долей во фразе: ровно из постановки (FR-09 — фраза из 8 долей). */
export const PHRASE_BEATS = 8;

/** Шагов на долю: сетка 1/16, как везде в проекте. */
const STEPS_PER_BEAT = 4;

/** Сколько ударных долей в фразе: плотность, которую реально повторить. */
export const PHRASE_HITS = 6;

/** Окно попадания в долю — то же окно сетки, что и везде (§8.3). */
const IN_GRID_WINDOW = 100;

/** Фраза: номера шагов сетки (шаг доли i — это i·4). */
export type Phrase = {
  /** Шаги с ударами, по возрастанию; первый — всегда 0 (сильная доля). */
  readonly steps: readonly number[];
  /** Всего долей во фразе (включая паузы). */
  readonly beats: number;
};

/** Следующее «случайное» 0…2^31 из seed — LCG, детерминированный. */
const nextRandom = (state: number): number =>
  (state * 1664525 + 1013904223) % 2147483648;

/**
 * Сгенерировать фразу по seed.
 *
 * Первая доля — всегда удар: фраза без сильной доли не читается как
 * фраза. Остальные выбираются без повторов.
 */
export const generatePhrase = (seed: number, hits = PHRASE_HITS): Phrase => {
  let random = Number.isFinite(seed) ? Math.abs(Math.trunc(seed)) : 0;
  const chosen = new Set<number>([0]);
  while (chosen.size < Math.min(Math.max(hits, 1), PHRASE_BEATS)) {
    random = nextRandom(random);
    chosen.add(random % PHRASE_BEATS);
  }
  const steps = [...chosen]
    .map((beat) => beat * STEPS_PER_BEAT)
    .sort((a, b) => a - b);
  return { steps, beats: PHRASE_BEATS };
};

/**
 * Оценка попытки: эталонные удары + удары игрока → отчёт.
 *
 * Каждому эталонному удару ищется ближайший удар игрока в окне сетки
 * (±100 мс от ожидаемого времени). Пары не переиспользуются: один удар
 * игрока закрывает только одну долю — «три в одну долю» не должно
 * превращать три пропущенные доли в попадания.
 *
 * Норма FR-09: не меньше 80 % долей совпало.
 */
export const ATTEMPT_PASS_RATIO = 0.8;

/** Результат попытки: отчёт точности + счёт совпадения долей. */
export type AttemptReport = TimingReport & {
  /** Эталонных долей с ударом игрока в окне. */
  readonly matchedBeats: number;
  /** Эталонных ударных долей всего. */
  readonly expectedBeats: number;
  /** matchedBeats / expectedBeats ≥ 0.8 — попытка сдана (FR-09). */
  readonly passed: boolean;
};

/**
 * Оценить попытку.
 *
 * @param phrase      эталон
 * @param grid        сетка (для пересчёта шага в длительность)
 * @param baseTimeMs  время первой доли попытки (в мс аудио-часов)
 * @param hitTimesMs  времена ударов игрока (мс аудио-часов)
 */
export const gradeAttempt = (
  phrase: Phrase,
  grid: GridSpec,
  baseTimeMs: number,
  hitTimesMs: readonly number[],
): AttemptReport | null => {
  if (!Number.isFinite(baseTimeMs)) return null;

  const stepMs = stepDurationMs(grid);
  const expectedMs = phrase.steps.map((step) => baseTimeMs + step * stepMs);

  // Свободные удары игрока: эталонное время забирает один удар навсегда.
  const available = [...hitTimesMs].filter(Number.isFinite);
  const deltas: number[] = [];
  let matchedBeats = 0;

  for (const expected of expectedMs) {
    let bestIndex = -1;
    let bestAbs = Number.POSITIVE_INFINITY;
    for (let i = 0; i < available.length; i += 1) {
      const hit = available[i];
      if (hit === undefined) continue;
      const abs = Math.abs(hit - expected);
      if (abs < bestAbs) {
        bestAbs = abs;
        bestIndex = i;
      }
    }
    const best = bestIndex >= 0 ? available[bestIndex] : undefined;
    if (best !== undefined && bestAbs <= IN_GRID_WINDOW) {
      matchedBeats += 1;
      deltas.push(best - expected);
      available.splice(bestIndex, 1);
    }
  }

  return {
    ...buildTimingReport(deltas),
    matchedBeats,
    expectedBeats: expectedMs.length,
    passed: expectedMs.length > 0 && matchedBeats / expectedMs.length >= ATTEMPT_PASS_RATIO,
  };
};
