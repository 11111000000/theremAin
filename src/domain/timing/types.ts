/**
 * Оценка попадания в ритм.
 *
 * «Попал в ноту» и «попал в ритм» — разные навыки, и в одно число их не
 * сводят (docs/POSTANOVKA.md §8.4). Здесь только ритмическая оценка: насколько
 * нажатия ложились рядом с шагами сетки.
 */

/** Вердикт одного нажатия относительно ближайшего шага сетки. */
export type TimingVerdict = 'perfect' | 'good' | 'loose' | 'miss';

/** Результат оценки одного нажатия. */
export type TapScore = {
  /** Вердикт: `perfect` — в самое ядро, `miss` — мимо сетки. */
  readonly verdict: TimingVerdict;
  /** Смещение от шага со знаком, мс: >0 — опоздание, <0 — спешка. */
  readonly deltaMs: number;
};

/** Сводный отчёт по серии нажатий. */
export type TimingReport = {
  /** Итоговая оценка 0…100: средний вес вердиктов, округлённый до целого. */
  readonly score: number;
  /** Засчитано попаданий — все вердикты, кроме `miss`. */
  readonly hits: number;
  /** Всего нажатий, учтённых в отчёте. */
  readonly total: number;
  /** Средний |delta| по нажатиям, мс. */
  readonly averageDeltaMs: number;
  /** Счётчик по вердиктам; все ключи присутствуют, даже с нулём. */
  readonly byVerdict: Record<TimingVerdict, number>;
};

/**
 * Оценка темпа по серии нажатий.
 *
 * Темп адаптивный: по последним нажатиям, медианой интервалов, чтобы
 * одиночный промах не дёргал темп (docs/POSTANOVKA.md §8.3).
 */
export type TempoEstimate = {
  /** Темп в BPM; null — данных не хватило. */
  readonly bpm: number | null;
  /** Интервалы, принятые после отбраковки и ограничения окном, мс. */
  readonly intervalsMs: readonly number[];
  /** Доля принятых интервалов от всех рассмотренных, 0…1. */
  readonly confidence: number;
};
