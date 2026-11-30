import { describe, expect, it } from 'vitest';

import { canFormChord, CHORD_MIN_SEMITONES, CHORD_WINDOW_MS, mergeChordNotes } from '~/domain/audio/chord';

const note = (atMs: number, midi: number, durationMs = 400) => ({ atMs, midi, durationMs });

describe('canFormChord', () => {
  it('ноты в окне и с разной высотой — аккорд', () => {
    expect(canFormChord(note(1000, 64), note(1020, 69))).toBe(true);
    expect(canFormChord(note(1000, 64), note(1000 + CHORD_WINDOW_MS, 69))).toBe(true);
  });

  it('дальше окна — не аккорд', () => {
    expect(canFormChord(note(1000, 64), note(1000 + CHORD_WINDOW_MS + 1, 69))).toBe(false);
  });

  it('одна высота — не аккорд, даже в окне', () => {
    expect(canFormChord(note(1000, 69), note(1020, 69))).toBe(false);
    expect(canFormChord(note(1000, 69), note(1020, 69 + CHORD_MIN_SEMITONES - 1))).toBe(false);
  });

  it('окно симметрично: штрих «снизу вверх» и «сверху вниз» равноправны', () => {
    expect(canFormChord(note(1020, 69), note(1000, 64))).toBe(true);
  });
});

describe('mergeChordNotes', () => {
  it('момент — от первой ноты, конец — от самой поздней', () => {
    const merged = mergeChordNotes(note(1000, 64, 400), note(1020, 69, 600));
    expect(merged.atMs).toBe(1000);
    expect(merged.durationMs).toBe(620); // 1020 + 600 − 1000
    expect(merged.midis).toEqual([64, 69]);
    expect(merged.midi).toBe(64);
  });

  it('высоты по возрастанию и без повторов', () => {
    const first = { ...note(1000, 64, 400), midis: [64, 69] };
    const merged = mergeChordNotes(first, note(1030, 64, 200));
    expect(merged.midis).toEqual([64, 69]);
  });

  it('третья нота добавляется к аккорду', () => {
    const first = { ...note(1000, 64, 400), midis: [64, 69] };
    const merged = mergeChordNotes(first, note(1040, 71, 300));
    expect(merged.midis).toEqual([64, 69, 71]);
  });
});
