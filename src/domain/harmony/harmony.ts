/**
 * Гармония: какой нотой приложение подыгрывает свисту.
 *
 * Правило простое и потому музыкальное: под устойчивой нотой человека
 * звучит квинта ниже — как диджериду у солиста. Не «гармонизация по
 * правилам» (это модуляция, а не игра), а поддержка: приложение держит
 * низ под твоим голосом и отпускает, когда ты замолчал.
 *
 * Две оговорки, которые делают решение живым:
 *  - подыгрывание начинается не сразу: нота должна ПРОСТОЯТЬ (STABLE_MS),
 *    иначе приложение дёргалось бы на каждом микрофонном шуме;
 *  - нота уходит вниз только до E1: ниже она уже не «подыгрывает», а
 *    гудит в колонках.
 *
 * Все числа — MIDI и миллисекунды: домен не знает ни про Web Audio, ни про
 * микрофон.
 */

/** Квинта вниз, в полутонах: главный интервал подыгрывания. */
export const FIFTH_BELOW_SEMITONES = -7;

/** Запасной интервал — кварта вверх, когда вниз уже некуда. */
export const FOURTH_ABOVE_SEMITONES = 5;

/** Нижняя граница гармонии, MIDI: ниже — уже не голос, а гул. */
export const HARMONY_MIN_MIDI = 40;

/** Верхняя граница гармонии, MIDI. */
export const HARMONY_MAX_MIDI = 96;

/** Сколько нота должна простоять, мс, прежде чем под неё подыграют. */
export const STABLE_MS = 350;

/**
 * Допуск стабильности, центы: на столько нота может «дрожать» внутри
 * ступени. Ступень меняется — нота другая; внутри ступени — та же нота.
 */
export const STABLE_CENTS = 35;

/** Порог уровня, ниже которого человека не слышно и подыгрывать нечего. */
export const AUDIBLE_LEVEL = 0.12;

/** Порог тишины, ниже которого гармония отпускает ноту. */
export const QUIET_LEVEL = 0.06;

/** Длительность ноты гармонии, мс: она держится, пока человек поёт. */
export const HARMONY_NOTE_MS = 1200;

/** Как часто гармония переподтверждается, мс: чтобы следовать за голосом. */
export const HARMONY_REFRESH_MS = 700;

/** Решение: какую ноту играть (или не играть ничего). */
export type HarmonyChoice = {
  /** Высота гармонии, MIDI. */
  readonly midi: number;
  /** Интервал к ноте человека, в полутонах (отрицательный — вниз). */
  readonly interval: number;
};

/**
 * Выбрать ноту гармонии.
 *
 * Ниже E1 квинта не помещается — берём кварту вверх: «подыгрывание»
 * снизу становится «подыгрыванием» сверху, но связь с голосом остаётся.
 */
export const chooseHarmony = (userMidi: number): HarmonyChoice | null => {
  if (!Number.isFinite(userMidi)) return null;

  const below = userMidi + FIFTH_BELOW_SEMITONES;
  if (below >= HARMONY_MIN_MIDI && below <= HARMONY_MAX_MIDI) {
    return { midi: below, interval: FIFTH_BELOW_SEMITONES };
  }

  const above = userMidi + FOURTH_ABOVE_SEMITONES;
  if (above >= HARMONY_MIN_MIDI && above <= HARMONY_MAX_MIDI) {
    return { midi: above, interval: FOURTH_ABOVE_SEMITONES };
  }

  return null;
};

/**
 * Держится ли нота: та же ступень.
 *
 * Сравнение — по MIDI-номеру ступени, а не по центам: центры колеблются
 * ВНУТРИ ноты (свист не стоит на квантовой сетке), и сравнение по ним
 * сочло бы пение дрожью. Ступень сменилась — значит, это уже другая нота.
 */
export const isStableNote = (previousMidi: number | null, currentMidi: number): boolean => {
  if (previousMidi === null) return false;
  if (!Number.isFinite(previousMidi) || !Number.isFinite(currentMidi)) return false;
  return previousMidi === currentMidi;
};
