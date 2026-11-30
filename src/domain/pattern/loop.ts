import { quantizeToStep, stepDurationMs, stepTimeMs } from '~/domain/grid/quantize';
import type { GridSpec } from '~/domain/grid/types';
import type { LoopHit, LoopPattern, RecordHitResult, ScheduledHit } from '~/domain/pattern/types';

/**
 * Ритм-луп: запись ударов и окно планировщика.
 *
 * Луп — это сетка, свёрнутая в кольцо: удар привязывается к ближайшему шагу,
 * номер шага берётся по модулю длины лупа, и паттерн повторяется столько,
 * сколько играет сессия. Время — всегда мс аудио-часов сценария: только
 * этот счётчик общий у детектора ударов и планировщика звука
 * (docs/POSTANOVKA.md §7.3).
 *
 * Удар всегда играется в своём месте — и живой (сразу, «фан-дубль»), и в
 * лупе (по расписанию). Квантование решает только, В КАКОЙ шаг лупа удар
 * записан и насколько он точен, — не когда он прозвучит в первый раз.
 */

/** Минимальная сила удара: тише человек не слышит смысла стучать. */
const MIN_HIT_STRENGTH = 0;

/** Максимальная сила удара: шкала триггера — 0…1. */
const MAX_HIT_STRENGTH = 1;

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

/** Пустой луп на заданную длину. */
export const emptyLoop = (bars: number, grid: GridSpec = DEFAULT_GRID): LoopPattern => ({
  grid,
  bars: sanitizeBars(bars),
  hits: [],
});

/** Рабочая длина лупа: нечисловая — 1 такт (паттерн из одного такта). */
const sanitizeBars = (bars: number): number => {
  if (!Number.isFinite(bars)) return 1;
  return Math.max(1, Math.trunc(bars));
};

/** Сила удара в 0…1: нечисловая — 0 (тише удара нет). */
const sanitizeStrength = (strength: number): number => {
  if (!Number.isFinite(strength)) return MIN_HIT_STRENGTH;
  return Math.min(MAX_HIT_STRENGTH, Math.max(MIN_HIT_STRENGTH, strength));
};

/** Сколько шагов в одном лупе. */
export const stepsInLoop = (pattern: LoopPattern): number =>
  pattern.bars * BEATS_PER_BAR * SUBDIVISION;

/** Остаток по модулю, неотрицательный: шаг −1 — это шаг конца лупа. */
const floorMod = (value: number, modulus: number): number =>
  ((value % modulus) + modulus) % modulus;

/**
 * Записать удар в луп.
 *
 * Удар привязывается к ближайшему шагу сетки; номер шага сворачивается в
 * кольцо лупа. Удар в тот же шаг заменяет прежний: человек стучит снова —
 * значит, уточняет силу, а не добавляет второй голос на ту же долю.
 *
 * Нечисловое время — null: у испорченного события нет шага, и записывать
 * его в паттерн значило бы превратить брак в правдивый ритм.
 */
export const recordHit = (
  pattern: LoopPattern,
  timeMs: number,
  strength: number,
): RecordHitResult | null => {
  const quantized = quantizeToStep(timeMs, pattern.grid);
  if (quantized === null) return null;

  const total = stepsInLoop(pattern);
  const stepInLoop = floorMod(quantized.step.index, total);
  const hit: LoopHit = {
    step: stepInLoop,
    strength: sanitizeStrength(strength),
    // Смещение сохраняем: квантование говорит, в какой ДОЛЕ удар, а
    // смещение — насколько человек от неё ушёл. Вместе они дают его ритм.
    offsetMs: quantized.deltaMs,
  };

  const kept = pattern.hits.filter((existing) => existing.step !== stepInLoop);
  const hits = [...kept, hit].sort((a, b) => a.step - b.step);

  return {
    pattern: { ...pattern, hits },
    step: quantized.step,
    deltaMs: quantized.deltaMs,
    inGrid: quantized.inGrid,
  };
};

/**
 * Удары лупа, попадающие в окно планировщика [fromMs, toMs).
 *
 * Луп бесконечно повторяется: удар шага s звучит в каждый момент
 * `stepTimeMs(grid, s + k·stepsInLoop)`. Окно планировщика мало (120 мс),
 * а период лупа — минимум сотни миллисекунд, поэтому в окно попадает не
 * больше одного повторения каждого удара; формула всё равно честна для
 * любого окна.
 */
export const hitsInRange = (
  pattern: LoopPattern,
  fromMs: number,
  toMs: number,
): readonly ScheduledHit[] => {
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs) return [];

  const total = stepsInLoop(pattern);
  const duration = stepDurationMs(pattern.grid);
  // Период лупа: свинг сдвигает отдельные шаги, но целое кольцо шагов
  // повторяется ровно — нечётность шага не меняется от прибавления чётного
  // числа шагов.
  const periodMs = total * duration;

  const scheduled: ScheduledHit[] = [];
  for (const hit of pattern.hits) {
    // Время шага плюс микро-тайминг удара: повторяется не сетка, а ритм
    // человека.
    const baseMs = stepTimeMs(pattern.grid, hit.step) + (hit.offsetMs ?? 0);
    const firstRepeat = Math.ceil((fromMs - baseMs) / periodMs);
    for (let repeat = firstRepeat; ; repeat += 1) {
      const timeMs = baseMs + repeat * periodMs;
      if (timeMs >= toMs) break;
      if (timeMs >= fromMs) {
        scheduled.push({ step: hit.step, timeMs, strength: hit.strength });
      }
    }
  }

  return scheduled.sort((a, b) => a.timeMs - b.timeMs);
};

/**
 * Пересчитать петлю под новый темп.
 *
 * Пока человек хлопает, оценка темпа уточняется: сетка едет, и старые
 * удары, записанные по старой сетке, должны переехать в новую. Иначе петля
 * расползлась бы: один удар — на шаг позже, другой — раньше.
 *
 * Шаги масштабируются пропорционально длине шага, смещения сохраняются:
 * микро-тайминг человека от темпа не зависит.
 */
export const reanchorPattern = (
  pattern: LoopPattern,
  previousGrid: GridSpec,
): LoopPattern => {
  const previousMs = stepDurationMs(previousGrid);
  const currentMs = stepDurationMs(pattern.grid);
  if (!Number.isFinite(previousMs) || previousMs <= 0 || currentMs <= 0) return pattern;
  if (previousMs === currentMs) return pattern;

  const ratio = previousMs / currentMs;
  const total = stepsInLoop(pattern);
  const hits = pattern.hits.map((hit) => ({
    ...hit,
    step: floorMod(Math.round(hit.step * ratio), total),
  }));
  return { ...pattern, hits };
};

/** Где шаг сидит внутри лупа: для оверлея и отчётов. */
export const stepCoordinates = (step: number): {
  readonly bar: number;
  readonly beat: number;
  readonly step: number;
} => {
  const stepsPerBar = BEATS_PER_BAR * SUBDIVISION;
  const safeStep = Number.isFinite(step) ? Math.trunc(step) : 0;
  const bar = Math.floor(safeStep / stepsPerBar);
  const inBar = safeStep - bar * stepsPerBar;
  return { bar, beat: Math.floor(inBar / SUBDIVISION), step: inBar - Math.floor(inBar / SUBDIVISION) * SUBDIVISION };
};
