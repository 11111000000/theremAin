/**
 * Аккорды от лада: трезвучия по ступеням и сектор позиции руки.
 *
 * Зачем
 * -----
 * Правая рука выбирает аккорд ПОЛОЖЕНИЕМ В КАДРЕ: кадр — это колесо
 * секторов, по сектору на ступень лада (в пентатонике 5, в мажоре/миноре
 * 7). Каждый сектор — трезвучие своей ступени, то есть все аккорды,
 * которые гармоничны в выбранной тональности: квинтовый круг, обрезанный
 * по ладу. Тоника — сверху, дальше по часовой; колесо рисуется на сцене,
 * так что география видна глазами.
 *
 * Трезвучие — ступени d, d+2, d+4 от тоники (с октавным переносом). Для
 * режима «свободно» аккордов нет: ступеней нет — null.
 */

import { SCALES, type ScaleSetting } from '~/domain/audio/scale';

/** Базовая октава арпеджио, MIDI: середина голоса гармонии. */
const ARPEGGIO_BASE_MIDI = 57;

/**
 * Центр колеса аккордов по X, доли кадра.
 *
 * Колесо живёт в ЛЕВОЙ руке и смещено из центра кадра влево-назад: левую
 * руку не надо тянуть насквозь (просьба игрока). Камера видит зеркально,
 * поэтому на экране сцены колесо окажется слева, у левой руки.
 */
export const CHORD_CENTER_X = 0.75;

/** Сколько секторов-аккордов у лада; 0 — лад «свободно». */
export const chordSectorCount = (setting: ScaleSetting): number => {
  if (setting.kind === 'free') return 0;
  const steps = SCALES[setting.kind];
  return steps === undefined ? 0 : steps.length;
};

/**
 * Трезвучие лада по индексу ступени.
 *
 * @param setting  лад и тоника
 * @param degree   индекс ступени (0 — тоника); шаг аккорда = +2 ступени
 * @param baseMidi куда положить корень (октава арпеджио)
 * @returns три MIDI-ноты; null — лад «свободно» (ступеней нет)
 */
export const scaleTriad = (
  setting: ScaleSetting,
  degree: number,
  baseMidi: number = ARPEGGIO_BASE_MIDI,
): readonly number[] | null => {
  const steps = setting.kind === 'free' ? undefined : SCALES[setting.kind];
  const count = steps?.length ?? 0;
  if (steps === undefined || count === 0) return null;
  const semiAt = (index: number): number => {
    const oct = Math.floor(index / count);
    const step = steps[index % count] ?? 0;
    return setting.tonic + step + 12 * oct;
  };
  return [0, 2, 4].map((offset) => baseMidi + semiAt(degree + offset));
};

/**
 * Номер сектора по позиции руки, 0…1 по обеим осям кадра.
 *
 * Угол считается от центра кадра: 0 — рука вверху, дальше по часовой.
 * Сектор 0 (вверху) — тоника.
 */
export const chordDegreeFor = (
  x: number,
  y: number,
  setting: ScaleSetting,
  centerX: number = CHORD_CENTER_X,
): number => {
  const count = chordSectorCount(setting);
  if (count === 0) return 0;
  // y здесь — ось ВЫСОТЫ (1 — рука вверху кадра).
  const dx = x - centerX;
  const up = y - 0.5;
  const turn = ((Math.atan2(dx, up) / (Math.PI * 2)) + 1) % 1;
  return Math.min(count - 1, Math.floor(turn * count));
};

/** Аккорд для позиции правой руки; null — лад «свободно» или битые числа. */
export const chordForPosition = (
  x: number,
  y: number,
  setting: ScaleSetting,
  centerX: number = CHORD_CENTER_X,
): readonly number[] | null => {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  if (chordSectorCount(setting) === 0) return null;
  return scaleTriad(setting, chordDegreeFor(x, y, setting, centerX));
};
