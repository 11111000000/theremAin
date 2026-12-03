import { quantizeToStep, stepDurationMs, stepTimeMs } from '~/domain/grid/quantize';
import type { GridSpec } from '~/domain/grid/types';
import type { LoopHit, LoopPattern, RecordHitResult, ScheduledHit } from '~/domain/pattern/types';

/**
 * Ритм-луп: запись ударов, границы цикла и окно планировщика.
 *
 * Логика лупа — как у настоящего логера:
 *
 *  1. **Запись растёт.** Удар кладётся в луп по ВРЕМЕНИ: сетка пригодилась
 *     для темпа и показа, но не для самого ритма.
 *  2. **Цикл закрывается паузой.** Человек хлопнул и замолчал — значит,
 *     фраза кончилась: цикл получает длину записанного отрезка.
 *  3. **Цикл повторяется.** Каждый удар звучит в своём моменте внутри
 *     цикла, а цикл повторяется целиком.
 *
 * Время — всегда мс аудио-часов сценария: только этот счётчик общий у
 * детектора ударов и планировщика звука (docs/POSTANOVKA.md §7.3).
 */

/** Минимальная сила удара: тише человек не слышит смысла стучать. */
const MIN_HIT_STRENGTH = 0;

/** Максимальная сила удара: шкала триггера — 0…1. */
const MAX_HIT_STRENGTH = 1;

/** Окно замены удара, мс: удар ближе этого — то же место, а не новое. */
const HIT_REPLACE_WINDOW_MS = 60;

/** Долей в такте: 4/4 — умолчание сетки, заявленное постановкой. */
const BEATS_PER_BAR = 4;

/** Шагов на долю: 1/16 — та сетка, к которой квантует постановка (FR-05). */
const SUBDIVISION = 4;

/** Сетка по умолчанию: 120 BPM, 4/4, шестнадцатые, без свинга. */
export const DEFAULT_GRID: GridSpec = {
  bpm: 120,
  beatsPerBar: BEATS_PER_BAR,
  subdivision: SUBDIVISION,
  swing: 0,
  offsetMs: 0,
};

/** Остаток по модулю, неотрицательный. */
const floorMod = (value: number, modulus: number): number =>
  ((value % modulus) + modulus) % modulus;

/** Сила удара в 0…1: нечисловая — 0 (тише удара нет). */
const sanitizeStrength = (strength: number): number => {
  if (!Number.isFinite(strength)) return MIN_HIT_STRENGTH;
  return Math.min(MAX_HIT_STRENGTH, Math.max(MIN_HIT_STRENGTH, strength));
};

/** Пустой луп: цикл открыт, ударов нет. */
export const emptyLoop = (bars: number, grid: GridSpec = DEFAULT_GRID): LoopPattern => ({
  grid,
  bars: sanitizeBars(bars),
  hits: [],
  cycleStartMs: 0,
  cycleMs: 0,
});

/** Рабочая длина по умолчанию, в тактах: нечисловая — 1. */
const sanitizeBars = (bars: number): number => {
  if (!Number.isFinite(bars)) return 1;
  return Math.max(1, Math.trunc(bars));
};

/** Сколько шагов в цикле: по длине цикла, а пока цикл открыт — по тактам. */
export const stepsInLoop = (pattern: LoopPattern): number => {
  if (pattern.cycleMs <= 0) return pattern.bars * BEATS_PER_BAR * SUBDIVISION;
  const stepMs = stepDurationMs(pattern.grid);
  if (!Number.isFinite(stepMs) || stepMs <= 0) return pattern.bars * BEATS_PER_BAR * SUBDIVISION;
  return Math.max(1, Math.round(pattern.cycleMs / stepMs));
};

/** Начало записи: время первого удара (цикл открыт — это и есть начало). */
export const firstHitAtMs = (pattern: LoopPattern): number | null => {
  const first = pattern.hits[0];
  return first === undefined ? null : first.atMs;
};

/** Положение удара внутри цикла, мс. */
export const phaseOfHit = (pattern: LoopPattern, hit: LoopHit): number => {
  if (pattern.cycleMs > 0) {
    return floorMod(hit.atMs - pattern.cycleStartMs, pattern.cycleMs);
  }
  const first = firstHitAtMs(pattern);
  return first === null ? 0 : hit.atMs - first;
};

/** Положение момента внутри цикла, мс. */
export const phaseInCycle = (pattern: LoopPattern, timeMs: number): number => {
  if (pattern.cycleMs > 0) {
    return floorMod(timeMs - pattern.cycleStartMs, pattern.cycleMs);
  }
  const first = firstHitAtMs(pattern);
  return first === null ? 0 : timeMs - first;
};

/**
 * Записать удар в луп.
 *
 * Удар кладётся по времени. Если такой момент уже записан (в пределах
 * окна замены) — он заменяет прежний: человек стукнул ещё раз, значит
 * уточнил силу, а не добавил второй голос.
 *
 * Когда цикл закрыт, удар попадает в СВОЮ позицию цикла: переигрывание
 * фразы на ходу заменяет удар в этой позиции, а не добавляет новый.
 */
export const recordHit = (
  pattern: LoopPattern,
  timeMs: number,
  strength: number,
): RecordHitResult | null => {
  if (!Number.isFinite(timeMs)) return null;

  const level = sanitizeStrength(strength);

  const phaseMs = phaseInCycle(pattern, timeMs);
  const quantized = quantizeToStep(timeMs, pattern.grid);

  // Совпадает ли новый удар с уже записанным?
  const sameSpot = pattern.hits.find((hit) => {
    const phase = phaseOfHit(pattern, hit);
    const distance = Math.abs(phase - phaseMs);
    // Окно замены — по времени, а не по сетке: свободный темп значит, что
    // «тот же момент» определяется миллисекундами, а не шагом сетки.
    return distance <= HIT_REPLACE_WINDOW_MS
      || (pattern.cycleMs > 0 && distance >= pattern.cycleMs - HIT_REPLACE_WINDOW_MS);
  });

  const hit: LoopHit = { atMs: timeMs, strength: level };
  const hits = sameSpot === undefined
    ? [...pattern.hits, hit].sort((a, b) => a.atMs - b.atMs)
    : pattern.hits.map((existing) => (existing.atMs === sameSpot.atMs ? hit : existing));

  const next: LoopPattern = { ...pattern, hits };

  return {
    pattern: next,
    atMs: timeMs,
    phaseMs,
    step: quantized?.step ?? { index: 0, timeMs, bar: 0, beat: 0, step: 0 },
    deltaMs: quantized?.deltaMs ?? 0,
    inGrid: quantized?.inGrid ?? false,
  };
};

/**
 * Замкнуть цикл на записанном отрезке.
 *
 * Цикл начинается с первого удара и длится до последнего плюс хвост: иначе
 * последний удар оказался бы ровно на границе и звучал бы дважды — в конце
 * одного повтора и в начале следующего.
 */
export const closeLoop = (pattern: LoopPattern, tailMs: number): LoopPattern => {
  const first = firstHitAtMs(pattern);
  const last = pattern.hits[pattern.hits.length - 1];
  if (first === null || last === undefined) return pattern;
  const tail = Number.isFinite(tailMs) && tailMs > 0 ? tailMs : 0;
  const cycleMs = Math.max(1, last.atMs - first + tail);
  return { ...pattern, cycleStartMs: first, cycleMs };
};

/**
 * Обрезать или удлинить цикл.
 *
 * Укорачивание выбрасывает удары за новым концом: их фаза в новом цикле
 * переехала бы в начало и звучала бы «чужим» моментом. Удлинение ничего
 * не выбрасывает — в хвосте просто тишина. Фаза каждого удара считается
 * по СТАРОМУ циклу: пере-нормировать до фильтра значило бы завернуть
 * «лишние» удары в начало.
 */
export const cutHitsToCycle = (pattern: LoopPattern, newCycleMs: number): LoopPattern => {
  if (pattern.cycleMs <= 0) return pattern;
  const cycleMs = Number.isFinite(newCycleMs) && newCycleMs > 0 ? newCycleMs : pattern.cycleMs;
  const hits = pattern.hits.filter((hit) => phaseOfHit(pattern, hit) < cycleMs);
  return { ...pattern, cycleMs, hits };
};

/** Цикл открыт (растёт) — ещё нечем повторять. */
export const isLoopOpen = (pattern: LoopPattern): boolean => pattern.cycleMs <= 0;

/**
 * Удары лупа, попадающие в окно планировщика [fromMs, toMs).
 *
 * Удар со временем `t` внутри цикла звучит в моменты
 * `cycleStart + phase + k·cycleMs`, а окно планировщика мало (120 мс), так
 * что в окно попадает не больше одного повтора каждого удара.
 */
export const hitsInRange = (
  pattern: LoopPattern,
  fromMs: number,
  toMs: number,
): readonly ScheduledHit[] => {
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs) return [];
  if (pattern.cycleMs <= 0) return [];

  const scheduled: ScheduledHit[] = [];
  for (const hit of pattern.hits) {
    const phaseMs = phaseOfHit(pattern, hit);
    const baseMs = pattern.cycleStartMs + phaseMs;
    const firstRepeat = Math.ceil((fromMs - baseMs) / pattern.cycleMs);
    for (let repeat = firstRepeat; ; repeat += 1) {
      const timeMs = baseMs + repeat * pattern.cycleMs;
      if (timeMs >= toMs) break;
      if (timeMs >= fromMs) {
        scheduled.push({ phaseMs, timeMs, strength: hit.strength });
      }
    }
  }
  return scheduled.sort((a, b) => a.timeMs - b.timeMs);
};

/**
 * Шаг сетки для показа: где удар стоит в цикле.
 *
 * Показывать надо не абсолютный шаг сетки, а место удара ВНУТРИ цикла:
 * человек хлопнул четыре раза — и четыре клетки на сетке, а не «шаг 40».
 */
export const hitSteps = (pattern: LoopPattern): readonly { readonly step: number; readonly strength: number }[] => {
  const total = stepsInLoop(pattern);
  const originMs = pattern.cycleStartMs;
  const originIndex = quantizeToStep(originMs, pattern.grid)?.step.index ?? 0;
  return pattern.hits.map((hit) => {
    const phaseMs = phaseOfHit(pattern, hit);
    const index = quantizeToStep(originMs + phaseMs, pattern.grid)?.step.index ?? originIndex;
    return { step: floorMod(index - originIndex, total), strength: hit.strength };
  });
};

/** Где шаг сидит внутри такта: для оверлея и отчётов. */
export const stepCoordinates = (step: number): {
  readonly bar: number;
  readonly beat: number;
  readonly step: number;
} => {
  const stepsPerBar = BEATS_PER_BAR * SUBDIVISION;
  const safeStep = Number.isFinite(step) ? Math.trunc(step) : 0;
  const bar = Math.floor(safeStep / stepsPerBar);
  const inBar = safeStep - bar * stepsPerBar;
  return {
    bar,
    beat: Math.floor(inBar / SUBDIVISION),
    step: inBar - Math.floor(inBar / SUBDIVISION) * SUBDIVISION,
  };
};

/**
 * Пересчитать петлю под новый темп.
 *
 * Пока человек хлопает, оценка темпа уточняется: сетка едет, и удары,
 * записанные по старой сетке, должны переехать в новую. Моменты ударов при
 * этом НЕ меняются — меняется только сетка, по которой их показывают.
 */
export const reanchorPattern = (
  pattern: LoopPattern,
  previousGrid: GridSpec,
): LoopPattern => {
  const previousMs = stepDurationMs(previousGrid);
  const currentMs = stepDurationMs(pattern.grid);
  if (!Number.isFinite(previousMs) || previousMs <= 0 || currentMs <= 0) return pattern;
  if (previousMs === currentMs) return pattern;
  // Моменты ударов абсолютные — пересчитывать нечего: меняется сетка, по
  // которой их показывают, но не сам ритм человека.
  return { ...pattern, grid: pattern.grid };
};

/** Время шага сетки по номеру — для показа бегунка. */
export const gridStepTimeMs = (grid: GridSpec, index: number): number => stepTimeMs(grid, index);
