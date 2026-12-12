import type { ScaleSetting } from '~/domain/audio/scale';
import { SCALES, snapMidi } from '~/domain/audio/scale';

/**
 * Гриф виолончели: прижатый палец выбирает СОСЕДНЮЮ ноту лада.
 *
 * Физика инструмента: ладонь (высота руки) держит базовую позицию на
 * «струне», палец прижимает её ближе или дальше — нота сдвигается на
 * несколько ступеней лада ОТ базовой, а не от тоники. Сколько ступеней —
 * номер прижатого пальца: 0 — открытая струна (базовая нота), 1 —
 * указательный (ступень выше), … 4 — мизинец.
 *
 * Чистые функции: на входе лад, база и номер пальца, на выходе — сдвиг в
 * полутонах. В свободном режиме гриф молчит: соседних ступеней не
 * существует, высота непрерывна по определению.
 */

/** Сколько позиций даёт гриф: открытая + четыре пальца. */
export const STOP_COUNT = 5;

/**
 * Сдвиг высоты для прижатого пальца.
 *
 * Считается от ПРИЛИПШЕЙ базы (базе всё равно дадут прилипнуть к ладу в
 * сессии): k ступеней лада вверх от неё. Пальца «выше пятой ступени» нет —
 * гриф из пяти позиций, дальше нужно двигать саму руку.
 */
export const fingerStopOffsetMidi = (
  setting: ScaleSetting,
  baseMidi: number,
  stop: number,
): number => {
  if (setting.kind === 'free' || !Number.isFinite(baseMidi)) return 0;
  const index = Number.isFinite(stop) ? Math.min(Math.max(Math.trunc(stop), 0), STOP_COUNT - 1) : 0;
  if (index <= 0) return 0;

  // Лестница ступеней лада вокруг базы: ближайшие классы на ±14 полутонов.
  const intervals = SCALES_BY_KIND[setting.kind];
  const base = snapMidi(baseMidi, setting);
  const candidates: number[] = [];
  for (const pitchClass of intervals.map((interval) => (setting.tonic + interval) % 12)) {
    const octave = 12 * Math.floor((base - 14 - pitchClass) / 12 + 1);
    for (let m = pitchClass + octave; m <= base + 14; m += 12) {
      if (m >= base - 14) candidates.push(m);
    }
  }
  candidates.sort((a, b) => a - b);

  // Индекс прилипшей базы в лестнице: ближайшая ступень к базе.
  let nearest = 0;
  let nearestAbs = Number.POSITIVE_INFINITY;
  for (let i = 0; i < candidates.length; i += 1) {
    const abs = Math.abs((candidates[i] ?? 0) - base);
    if (abs < nearestAbs) {
      nearestAbs = abs;
      nearest = i;
    }
  }

  const target = candidates[nearest + index];
  if (target === undefined) return 0;
  return target - (candidates[nearest] ?? base);
};

const SCALES_BY_KIND = SCALES;
