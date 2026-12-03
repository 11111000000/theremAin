import { describe, expect, it } from 'vitest';

import { BASS_ROOT_MIDI, BASS_SCALE, bassLine, bassNotesInRange, bassNotesInCycle } from '~/domain/bass/line';
import { DEFAULT_GRID } from '~/domain/pattern/loop';

describe('bassLine', () => {
  it('нота на каждой доле лупа', () => {
    const line = bassLine(1);
    // Такт 4/4 по шестнадцатым = 16 шагов, нота на каждой доле → 4 ноты.
    expect(line).toHaveLength(4);
    expect(line.map((note) => note.step)).toEqual([0, 4, 8, 12]);
  });

  it('высота идёт по пентатонике от корня, сильная доля — квинта вверх', () => {
    const line = bassLine(1);
    expect(line[0]?.midi).toBe(BASS_ROOT_MIDI + BASS_SCALE[0]! + 7);
    expect(line[1]?.midi).toBe(BASS_ROOT_MIDI + BASS_SCALE[1]!);
    expect(line.every((note) => note.midi >= BASS_ROOT_MIDI)).toBe(true);
  });

  it('два такта — вдвое больше нот', () => {
    expect(bassLine(2)).toHaveLength(8);
  });
});

describe('bassNotesInRange', () => {
  it('нота в своём окне', () => {
    // 120 BPM, 1/16 → шаг 125 мс.
    const notes = bassNotesInRange(DEFAULT_GRID, 1, 0, 125);
    expect(notes).toHaveLength(1);
    expect(notes[0]?.midi).toBe(BASS_ROOT_MIDI + BASS_SCALE[0]! + 7);
    expect(notes[0]?.timeMs).toBe(0);
  });

  it('линия повторяется по кольцу лупа', () => {
    // Период лупа: 16 шагов × 125 мс = 2000 мс.
    const notes = bassNotesInRange(DEFAULT_GRID, 1, 1990, 2010);
    expect(notes).toHaveLength(1);
    expect(notes[0]?.timeMs).toBe(2000);
  });

  it('вывернутое окно — пусто', () => {
    expect(bassNotesInRange(DEFAULT_GRID, 1, 500, 400)).toEqual([]);
    expect(bassNotesInRange(DEFAULT_GRID, 1, Number.NaN, 400)).toEqual([]);
  });
});

describe('bassNotesInCycle — свободный темп', () => {
  it('четыре доли ЧЕТВЕРТЯМИ ЦИКЛА, сетка не важна', () => {
    // Цикл 3.2 с (насвистел свободно) — доли по 800 мс, не по сетке.
    const notes = bassNotesInCycle(1000, 3200, 1000, 4200);
    expect(notes.map((note) => note.timeMs)).toEqual([1000, 1800, 2600, 3400]);
    const first = notes[0]!;
    const second = notes[1]!;
    // Интервал между нотами — четверть цикла.
    expect(second.timeMs - first.timeMs).toBe(800);
  });

  it('короткий цикл — короткие доли, тот же пульс четвертями', () => {
    const notes = bassNotesInCycle(1000, 520, 1000, 1520);
    expect(notes.map((note) => note.timeMs)).toEqual([1000, 1130, 1260, 1390]);
  });
});
