import { describe, expect, it } from 'vitest';

import { chordRootsForCycle } from '~/domain/harmony/chords';
import type { MelodyLoop, MelodyNote } from '~/domain/melody/types';

const note = (midi: number, atMs: number, durationMs: number): MelodyNote => ({
  atMs,
  midi,
  durationMs,
});

const melodyOf = (notes: readonly MelodyNote[]): MelodyLoop => ({ notes });

/** Цикл 2 секунды, 4 доли по 500 мс, старт с 0. */
const CYCLE = 2000;
const BEATS = 4;

describe('chordRootsForCycle', () => {
  it('одна нота на всю долю — корень её pitch class', () => {
    const melody = melodyOf([note(60, 0, 500)]); // C4
    const chords = chordRootsForCycle(melody, 0, CYCLE, BEATS);

    expect(chords[0]).toEqual({ beat: 0, rootPc: 0 });
  });

  it('мажорное трезвучие C-E-G — корень C, а не самая частая нота', () => {
    const melody = melodyOf([
      note(60, 0, 500), // C
      note(64, 0, 500), // E
      note(67, 0, 500), // G
    ]);
    const chords = chordRootsForCycle(melody, 0, CYCLE, BEATS);
    expect(chords[0]?.rootPc).toBe(0);
  });

  it('минорное трезвучие A-C-E — корень A', () => {
    const melody = melodyOf([
      note(57, 0, 500), // A3
      note(60, 0, 500), // C
      note(64, 0, 500), // E
    ]);
    const chords = chordRootsForCycle(melody, 0, CYCLE, BEATS);
    expect(chords[0]?.rootPc).toBe(9);
  });

  it('длинная нота держит гармонию на всём протяжении', () => {
    // F3 звучит 2 с — все четыре доли должны быть F (pc 5).
    const melody = melodyOf([note(53, 0, 2000)]);
    const chords = chordRootsForCycle(melody, 0, CYCLE, BEATS);
    expect(chords.map((chord) => chord.rootPc)).toEqual([5, 5, 5, 5]);
  });

  it('пустая доля наследует корень предыдущей', () => {
    const melody = melodyOf([note(60, 0, 500)]); // только первая доля
    const chords = chordRootsForCycle(melody, 0, CYCLE, BEATS);
    expect(chords.map((chord) => chord.rootPc)).toEqual([0, 0, 0, 0]);
  });

  it('мелодии нет совсем — корней нет', () => {
    const chords = chordRootsForCycle(melodyOf([]), 0, CYCLE, BEATS);
    expect(chords.map((chord) => chord.rootPc)).toEqual([null, null, null, null]);
  });

  it('гармония меняется между долями: вторая доля — другая нота', () => {
    const melody = melodyOf([
      note(60, 0, 500), // C в первой доле
      note(64, 500, 500), // E во второй доле
    ]);
    const chords = chordRootsForCycle(melody, 0, CYCLE, BEATS);
    expect(chords[0]?.rootPc).toBe(0);
    // Соло E объясняется сама собой: корень — E.
    expect(chords[1]?.rootPc).toBe(4);
  });

  it('нота, пересекающая границу доли, весит в обеих', () => {
    // C начинается в 400 мс и длится 200: весит в первой доле (100 мс)
    // и во второй (100 мс). E во второй — 500 мс.
    const melody = melodyOf([
      note(60, 400, 200),
      note(64, 500, 500),
    ]);
    const chords = chordRootsForCycle(melody, 0, CYCLE, BEATS);
    // Вторая доля: звучат C (100 мс) и E (500 мс) — двухзвучие C+E
    // объясняет нижний: C является корнем для E (C+4=E). Веса не меняют
    // этого: score(C) = C + E = 600 > score(E) = E = 500.
    expect(chords[1]?.rootPc).toBe(0);
    // Первая доля: только C — корень C.
    expect(chords[0]?.rootPc).toBe(0);
  });

  it('нота с фазой у конца цикла работает в следующем круге', () => {
    // Цикл стартует с 10000: нота на 19800 мс — фаза 1800 (последняя доля),
    // длится 400 мс и переходит за границу цикла; в рамках этой проверки
    // важна фаза: она в последней доле.
    const melody = melodyOf([note(65, 11800, 400)]);
    const chords = chordRootsForCycle(melody, 10000, CYCLE, BEATS);
    expect(chords[3]?.rootPc).toBe(5);
  });

  it('вырожденный цикл — пусто без падений', () => {
    const melody = melodyOf([note(60, 0, 500)]);
    expect(chordRootsForCycle(melody, 0, 0, BEATS)).toEqual([]);
    expect(chordRootsForCycle(melody, 0, Number.NaN, BEATS)).toEqual([]);
  });

  it('штрих весит всеми высотами аккорда, не только нижней', () => {
    // Нижняя нота штриха — E, но полный аккорд C-E-G: корень C.
    const melody = melodyOf([note(64, 0, 500)]);
    const strum: MelodyNote = { atMs: 0, midi: 64, durationMs: 500, midis: [60, 64, 67] };
    const full = chordRootsForCycle(melodyOf([strum]), 0, CYCLE, BEATS);
    const partial = chordRootsForCycle(melody, 0, CYCLE, BEATS);

    expect(full[0]?.rootPc).toBe(0);
    expect(partial[0]?.rootPc).toBe(4);
  });
});
