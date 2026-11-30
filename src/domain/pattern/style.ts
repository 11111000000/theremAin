import type { GridSpec } from '~/domain/grid/types';
import { median } from '~/domain/util/median';

/**
 * Стили ритма: как приложение читает и играет то, что человек стучит.
 *
 * Стиль — это НЕ «уровень сложности» и не «игра». Это прочтение ритма:
 * ровный, шафу (длинная-короткая пара), тройное деление, половинный или
 * двойной темп. Приложение не спорит с человеком: оно слышит темп и
 * настраивает сетку и бас под стиль, который человек выбрал или который
 * приложение само узнало.
 *
 * Доли в стиле описаны в тех же единицах, что и сетка: `swing` — сдвиг
 * нечётных шагов, `subdivision` — шагов на долю, `tempoFactor` — во сколько
 * раз темп сетки отличается от услышанного.
 */

/** Идентификатор стиля. */
export type RhythmStyleId = 'straight' | 'swing' | 'triplet' | 'halfTime' | 'doubleTime';

/** Описание стиля. */
export type RhythmStyle = {
  readonly id: RhythmStyleId;
  /** Короткое имя для человека. */
  readonly label: string;
  /** Пояснение в одну строку: что приложение будет делать. */
  readonly note: string;
  /** Сдвиг нечётных шагов, 0…0.6 (тот же диапазон, что у `time.swing`). */
  readonly swing: number;
  /** Шагов на долю: 4 — шестнадцатые, 3 — тройное деление. */
  readonly subdivision: number;
  /** Во сколько раз темп сетки отличается от услышанного. */
  readonly tempoFactor: number;
};

/** Стили по умолчанию: порядок — как в переключателе. */
export const RHYTHM_STYLES: readonly RhythmStyle[] = [
  {
    id: 'straight',
    label: 'Ровный',
    note: 'шестнадцатые на равные доли',
    swing: 0,
    subdivision: 4,
    tempoFactor: 1,
  },
  {
    id: 'swing',
    label: 'Шафу',
    note: 'длинная-короткая пара, шаг 3:2',
    swing: 0.6,
    subdivision: 4,
    tempoFactor: 1,
  },
  {
    id: 'triplet',
    label: 'Тройной',
    note: 'тройное деление доли',
    swing: 0,
    subdivision: 3,
    tempoFactor: 1,
  },
  {
    id: 'halfTime',
    label: 'Половинный',
    note: 'темп вдвое медленнее услышанного',
    swing: 0,
    subdivision: 4,
    tempoFactor: 0.5,
  },
  {
    id: 'doubleTime',
    label: 'Двойной',
    note: 'темп вдвое быстрее услышанного',
    swing: 0,
    subdivision: 4,
    tempoFactor: 2,
  },
];

/** Стиль по идентификатору; неизвестный id — ровный (стиль по умолчанию). */
export const styleById = (id: RhythmStyleId): RhythmStyle =>
  RHYTHM_STYLES.find((style) => style.id === id) ?? RHYTHM_STYLES[0]!;

/**
 * Сетка под стиль.
 *
 * Темп берётся из базовой сетки (это услышанный или заданный темп), а
 * стиль добавляет к нему свинг, деление и множитель. Разделение и свинг
 * меняют ШАГ, а множитель — ТЕМП: «половинный» играет те же доли вдвое
 * медленнее.
 */
export const styleGrid = (style: RhythmStyle, base: GridSpec): GridSpec => ({
  ...base,
  bpm: base.bpm * style.tempoFactor,
  swing: style.swing,
  subdivision: style.subdivision,
});

/** Догадка о стиле: что приложение услышало и насколько уверено. */
export type StyleGuess = {
  readonly style: RhythmStyleId;
  /** Уверенность 0…1. */
  readonly confidence: number;
  /** Почему такой вывод — одной строкой, по-русски. */
  readonly reason: string;
};

/** Интервалов нужно, чтобы вообще что-то сказать о стиле. */
export const MIN_INTERVALS_FOR_STYLE = 4;

/**
 * Узнать стиль по интервалам между ударами.
 *
 * Логика:
 *  - **Шафу**: длинная-короткая пара — чётные интервалы отличаются от
 *    нечётных примерно вдвое (2:1 — классический шуффл).
 *  - **Тройной**: тройки, где один интервал длиннее двух других примерно
 *    втрое (3:1 — «раз-два-три» внутри доли).
 *  - **Ровный**: всё остальное — интервалы примерно равны.
 *
 * Уверенность — не «процент вероятности», а мера близости к идеалу:
 * ровно 2:1 → 1, ровно 1:1 → 0. Честная формула, а не калибровка.
 */
export const detectStyle = (intervalsMs: readonly number[]): StyleGuess | null => {
  const intervals = intervalsMs.filter((value) => Number.isFinite(value) && value > 0);
  if (intervals.length < MIN_INTERVALS_FOR_STYLE) return null;

  const even = intervals.filter((_, index) => index % 2 === 0);
  const odd = intervals.filter((_, index) => index % 2 === 1);
  if (even.length === 0 || odd.length === 0) return null;

  const evenMedian = median(even);
  const oddMedian = median(odd);
  // Отношение длинного к короткому: больше единицы — «длинная» на чётных.
  const swingRatio = Math.max(evenMedian / oddMedian, oddMedian / evenMedian);
  const swingConfidence = closeness(swingRatio, 2);

  const tripletConfidence = tripletScore(intervals);

  if (swingConfidence >= tripletConfidence && swingConfidence > 0) {
    return {
      style: 'swing',
      confidence: swingConfidence,
      reason: `длинная-короткая пара, ${round(swingRatio)}:1`,
    };
  }
  if (tripletConfidence > 0) {
    return {
      style: 'triplet',
      confidence: tripletConfidence,
      reason: 'тройное деление доли',
    };
  }

  const spread = intervals[0] !== undefined && intervals[intervals.length - 1] !== undefined
    ? Math.max(...intervals) / Math.min(...intervals)
    : 1;
  const straightConfidence = closeness(spread, 1);
  return {
    style: 'straight',
    confidence: straightConfidence,
    reason: `удары ровные, разброс ${round(spread)}:1`,
  };
};

/**
 * Близость отношения к идеалу: 1 — совпадение, 0 — на порядок в сторону.
 *
 * Логарифм по основанию 2: отношение 2:1 против идеала 2:1 даёт 1, а 1:1
 * против 2:1 — ноль. Промежуточные значения честно показывают, насколько
 * ритм «похож», а не «уверен».
 */
const closeness = (ratio: number, ideal: number): number => {
  if (!Number.isFinite(ratio) || ratio <= 0) return 0;
  const distance = Math.abs(Math.log2(ratio / ideal));
  return distance >= 1 ? 0 : 1 - distance;
};

/** Оценка тройного деления: тройки интервалов с отношением около 3:1. */
const tripletScore = (intervals: readonly number[]): number => {
  let best = 0;
  for (let start = 0; start + 2 < intervals.length; start += 3) {
    const triple = intervals.slice(start, start + 3);
    const max = Math.max(...triple);
    const min = Math.min(...triple);
    if (min <= 0) continue;
    const score = closeness(max / min, 3);
    if (score > best) best = score;
  }
  return best;
};

/** Округление для текста: два знака — достаточно для отношения. */
const round = (value: number): number => Math.round(value * 100) / 100;
