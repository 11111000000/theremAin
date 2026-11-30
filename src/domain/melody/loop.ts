import { canFormChord, mergeChordNotes } from '~/domain/audio/chord';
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

/** Результат записи ноты в мелодию. */
export type RecordMelodyResult = {
  /** Мелодия с записанной нотой. */
  readonly melody: MelodyLoop;
  /**
   * Нота слилась в аккорд — то есть это был ШТРИХ по струнам.
   *
   * Штрих — это ещё и удар ритма: сессия узнаёт об этом отсюда и кладёт
   * его в ритм-петлю так же, как хлопок.
   */
  readonly mergedIntoChord: boolean;
};

/**
 * Записать ноту в мелодию.
 *
 * Три случая:
 *
 *  1. Рядом (в пределах половины шага) уже стоит ТА ЖЕ высота — человек
 *     переиграл тот же момент: заменяем ноту.
 *  2. Рядом стоит ДРУГАЯ высота (аккордное окно штриха) — сливаем в
 *     аккорд: штрих по струнам — это несколько нот одним жестом.
 *  3. Рядом ничего нет — добавляем новую ноту.
 */
export const recordMelodyNote = (
  melody: MelodyLoop,
  atMs: number,
  midi: number,
  durationMs: number,
  grid: GridSpec,
): RecordMelodyResult => {
  if (!Number.isFinite(atMs) || !Number.isFinite(midi)) {
    return { melody, mergedIntoChord: false };
  }

  const stepMs = stepDurationMs(grid);
  const halfStep = Number.isFinite(stepMs) ? stepMs / 2 : 0;
  const incoming: MelodyNote = { atMs, midi, durationMs: sanitizeDuration(durationMs, 0) };

  // Приоритет — аккорд: штрих важнее «замены того же момента».
  const strum = melody.notes.find((existing) => canFormChord(existing, incoming));
  if (strum !== undefined) {
    const mergedRaw = mergeChordNotes(strum, incoming);
    const merged: MelodyNote = mergedRaw.midis === undefined
      ? { atMs: mergedRaw.atMs, midi: mergedRaw.midi, durationMs: mergedRaw.durationMs }
      : {
          atMs: mergedRaw.atMs,
          midi: mergedRaw.midi,
          durationMs: mergedRaw.durationMs,
          midis: mergedRaw.midis,
        };
    const notes = melody.notes.map((existing) => (existing.atMs === strum.atMs ? merged : existing));
    return { melody: { notes }, mergedIntoChord: true };
  }

  const same = melody.notes.find((existing) => Math.abs(existing.atMs - atMs) <= halfStep);
  const notes = same === undefined
    ? [...melody.notes, incoming].sort((a, b) => a.atMs - b.atMs)
    : melody.notes.map((existing) => (existing.atMs === same.atMs ? incoming : existing));

  return { melody: { notes }, mergedIntoChord: false };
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
          ...(note.midis === undefined ? {} : { midis: note.midis }),
        });
      }
    }
  }
  return scheduled.sort((a, b) => a.timeMs - b.timeMs);
};

/** Сколько нот записано в мелодии. */
export const melodyNoteCount = (melody: MelodyLoop): number => melody.notes.length;
