import { stepDurationMs } from '~/domain/grid/quantize';
import type { GridSpec } from '~/domain/grid/types';
import type { MelodyLoop, MelodyNote, ScheduledMelodyNote } from '~/domain/melody/types';

/**
 * Мелодическая петля: запись нот и их повтор вместе с ритмом.
 *
 * Ноты кладутся по ВРЕМЕНИ, как и удары: мелодия — это не сетка, а то, что
 * человек наиграл. Повтор считается от границ ритм-петли: нота со своим
 * моментом внутри цикла звучит в каждом круге на своём месте.
 */

/** Минимальная длительность ноты, мс: короче — щелчок, а не нота. */
const MIN_NOTE_DURATION_MS = 60;

/** Пустая мелодия. */
export const emptyMelody = (): MelodyLoop => ({ notes: [] });

/** Длительность ноты: короче 60 мс — щелчок; длиннее цикла — обрезаем. */
const sanitizeDuration = (durationMs: number, cycleMs: number): number => {
  if (!Number.isFinite(durationMs)) return MIN_NOTE_DURATION_MS;
  const limit = cycleMs > 0 ? cycleMs : Number.POSITIVE_INFINITY;
  return Math.max(MIN_NOTE_DURATION_MS, Math.min(durationMs, limit));
};

/**
 * Записать ноту в мелодию.
 *
 * Если в том же месте уже есть нота — она заменяется: человек переиграл
 * тот же момент, а не добавил вторую ноту в одну долю.
 */
export const recordMelodyNote = (
  melody: MelodyLoop,
  atMs: number,
  midi: number,
  durationMs: number,
  grid: GridSpec,
): MelodyLoop => {
  if (!Number.isFinite(atMs) || !Number.isFinite(midi)) return melody;

  const stepMs = stepDurationMs(grid);
  const halfStep = Number.isFinite(stepMs) ? stepMs / 2 : 0;
  const note: MelodyNote = { atMs, midi, durationMs: sanitizeDuration(durationMs, 0) };

  const same = melody.notes.find((existing) => Math.abs(existing.atMs - atMs) <= halfStep);
  const notes = same === undefined
    ? [...melody.notes, note].sort((a, b) => a.atMs - b.atMs)
    : melody.notes.map((existing) => (existing.atMs === same.atMs ? note : existing));

  return { notes };
};

/**
 * Ноты мелодии, попадающие в окно планировщика [fromMs, toMs).
 *
 * Момент ноты внутри цикла — её фаза; звучит она в каждом круге цикла на
 * этом месте. Длительность ноты обрезается концом цикла: нота, пережившая
 * свой круг, превратилась бы в хвост поверх следующей.
 */
export const melodyNotesInRange = (
  melody: MelodyLoop,
  cycleStartMs: number,
  cycleMs: number,
  fromMs: number,
  toMs: number,
): readonly ScheduledMelodyNote[] => {
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs) return [];
  if (!Number.isFinite(cycleMs) || cycleMs <= 0) return [];

  const scheduled: ScheduledMelodyNote[] = [];
  for (const note of melody.notes) {
    const phaseMs = ((note.atMs - cycleStartMs) % cycleMs + cycleMs) % cycleMs;
    const baseMs = cycleStartMs + phaseMs;
    const firstRepeat = Math.ceil((fromMs - baseMs) / cycleMs);
    for (let repeat = firstRepeat; ; repeat += 1) {
      const timeMs = baseMs + repeat * cycleMs;
      if (timeMs >= toMs) break;
      if (timeMs >= fromMs) {
        scheduled.push({
          midi: note.midi,
          durationMs: sanitizeDuration(note.durationMs, cycleMs - phaseMs),
          timeMs,
        });
      }
    }
  }
  return scheduled.sort((a, b) => a.timeMs - b.timeMs);
};

/** Сколько нот записано в мелодии. */
export const melodyNoteCount = (melody: MelodyLoop): number => melody.notes.length;
