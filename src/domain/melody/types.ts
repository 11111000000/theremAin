/**
 * Мелодическая петля: то, что человек насвистел.
 *
 * Отдельно от ритма: ритм — это удары, мелодия — это ноты. Но играют они
 * вместе, поэтому мелодия лежит на той же временной шкале, что и петла
 * ритма: приложение повторяет мелодию В РИТМЕ, который человек задал
 * хлопками (docs/POSTANOVKA.md §5, режим «Повторяй»).
 */

/** Одна записанная нота: момент, высота и длительность. */
export type MelodyNote = {
  /** Начало ноты, мс аудио-часов сценария (абсолютное время). */
  readonly atMs: number;
  /** Высота в MIDI. */
  readonly midi: number;
  /** Длительность, мс. */
  readonly durationMs: number;
};

/** Мелодическая петля: записанные ноты. */
export type MelodyLoop = {
  readonly notes: readonly MelodyNote[];
};

/** Нота мелодии, готовая к звучанию. */
export type ScheduledMelodyNote = {
  readonly midi: number;
  readonly durationMs: number;
  readonly timeMs: number;
};
