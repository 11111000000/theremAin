/**
 * Аккорды от лада: трезвучие по ступени и выбор квадрантом.
 *
 * Зачем
 * -----
 * Правая рука ведёт громкость, но её ПОЛОЖЕНИЕ в кадре свободно: четыре
 * угла = четыре аккорда лада (I, IV, V, vi). Рука ушла влево-вверх —
 * зазвучал субдоминант, и арпеджио подыгрывает мелодии. Выбор — в
 * привязках невозможен (аккорд не параметр), поэтому это домен: чистая
 * функция от лада и позиции.
 *
 * Трезвучие — ступени d, d+2, d+4 от тоники (с октавным переносом): в
 * пентатонике это звучит мягко, в мажоре/миноре — «настоящими» аккордами.
 * Для `free` аккорды не определены: там нет ступеней — null.
 */

import { SCALES, type ScaleSetting } from '~/domain/audio/scale';

/** Базовая октава арпеджио, MIDI: середина голоса гармонии. */
const ARPEGGIO_BASE_MIDI = 57;

/**
 * Трезвучие лада по индексу ступени.
 *
 * @param setting  лад и тоника
 * @param degree   индекс ступени (0 — тоника); шаг аккорда = +2 ступени
 * @param baseMidi куда положить корень (октава арпеджио)
 * @returns три MIDI-ноты; null — лад `free` (ступеней нет)
 */
export const scaleTriad = (
  setting: ScaleSetting,
  degree: number,
  baseMidi: number = ARPEGGIO_BASE_MIDI,
): readonly number[] | null => {
  const steps = setting.kind === 'free' ? undefined : SCALES[setting.kind];
  if (steps === undefined || steps.length === 0) return null;
  const semiAt = (index: number): number => {
    const oct = Math.floor(index / steps.length);
    const step = steps[index % steps.length] ?? 0;
    return setting.tonic + step + 12 * oct;
  };
  return [0, 2, 4].map((offset) => baseMidi + semiAt(degree + offset));
};

/**
 * Ступень аккорда по квадранту позиции руки, 0…1 по обеим осям.
 *
 * Низ-слева — дом (I), влево-вверх — субдоминант (IV), вправо-вниз —
 * доминант (V), вправо-вверх — относительный (vi): «дом внизу, вверх и
 * вправо — напряжение».
 */
export const chordDegreeFor = (x: number, y: number): number => {
  const right = x >= 0.5;
  const up = y >= 0.5;
  if (!right && up) return 3;
  if (right && up) return 5;
  if (right) return 4;
  return 0;
};

/** Аккорд для позиции правой руки; null — лад `free` или битые числа. */
export const chordForPosition = (
  x: number,
  y: number,
  setting: ScaleSetting,
): readonly number[] | null => {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return scaleTriad(setting, chordDegreeFor(x, y));
};
