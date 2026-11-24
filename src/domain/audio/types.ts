/**
 * Общие типы аудио-контура.
 *
 * Согласованы и постановкой (docs/POSTANOVKA.md §7.3), и входной шиной
 * (docs/INPUT-BUS.md §3): «сырой» кадр из микрофона → доменный детектор →
 * событие источника на шине.
 */

/** Кадр детекции высоты (результат MPM/pitchy). */
export type PitchFrame = {
  /** Частота в Гц; null — детектор не смог определить. */
  readonly hz: number | null;
  /** Уверенность 0..1 (высота пика NSDF в MPM). */
  readonly clarity: number;
  /** RMS сигнала в момент кадра. */
  readonly rms: number;
  /** Мс аудио-часов сценария. */
  readonly timestampMs: number;
};

/**
 * Кадр уровня: то, что нужно детектору транзиентов. Считается на
 * главном потоке (дёшево), в отличие от детекции высоты (идёт в воркер).
 */
export type LevelFrame = {
  readonly rms: number;
  /** Спектральный центроид в Гц — по нему удар сортируется на kick/snare/hat. */
  readonly centroidHz: number;
  /**
   * Доля энергии спектра выше ~4 кГц (0..1). Это признак шума и дыхания:
   * свист даёт мало, вдох — много. Считается на главном потоке из
   * `getFloatFrequencyData` — дешевле, чем полноценный спектральный анализ.
   */
  readonly highFreqRatio: number;
  readonly timestampMs: number;
};

/**
 * Тип удара по спектру.
 *
 * `self` — не тембр, а помета: удар услышан, но это звук, воспроизведённый
 * самим приложением (docs/POSTANOVKA.md §8.2), в ритм он не попадает.
 */
export type OnsetKind = 'kick' | 'snare' | 'hat' | 'click' | 'self';

/** Событие удара. */
export type OnsetEvent = {
  /** Мс аудио-часов сценария. */
  readonly atMs: number;
  /** Сила удара 0..1. */
  readonly strength: number;
  readonly kind: OnsetKind;
  /** Уверенность 0..1. */
  readonly confidence: number;
};

/** Нота, собранная из последовательности кадров высоты. */
export type TrackedNote = {
  readonly midi: number;
  /** Отклонение в центах от опорной частоты. */
  readonly cents: number;
  readonly startMs: number;
  readonly durationMs: number;
  /** Стандартное отклонение центов за время ноты: 0 — ровный тон, >30 — вибрато. */
  readonly vibratoCents: number;
};
