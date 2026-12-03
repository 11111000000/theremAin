import { describe, expect, it } from 'vitest';

import {
  emptyMelody,
  melodyNoteCount,
  melodyNotesInRange,
  recordMelodyNote,
} from '~/domain/melody/loop';

/** Записать ноту и вернуть мелодию. */
const put = (melody: ReturnType<typeof emptyMelody>, atMs: number, midi: number, durationMs = 400): ReturnType<typeof emptyMelody> =>
  recordMelodyNote(melody, atMs, midi, durationMs).melody;

describe('recordMelodyNote — запись ноты', () => {
  it('нота помнит момент, высоту и длительность', () => {
    const melody = put(emptyMelody(), 1000, 69, 400);

    expect(melody.notes).toEqual([{ atMs: 1000, midi: 69, durationMs: 400 }]);
    expect(melodyNoteCount(melody)).toBe(1);
  });

  it('переигранный момент той же высоты заменяет ноту', () => {
    let melody = put(emptyMelody(), 1000, 69, 400);
    melody = put(melody, 1010, 69, 300);

    expect(melody.notes).toHaveLength(1);
    expect(melody.notes[0]?.midi).toBe(69);
    expect(melody.notes[0]?.midis).toBeUndefined();
  });

  it('две разные ноты — две записи', () => {
    let melody = put(emptyMelody(), 1000, 69, 400);
    melody = put(melody, 1400, 72, 400);

    expect(melody.notes).toHaveLength(2);
  });

  it('битые значения не попадают в мелодию', () => {
    const melody = recordMelodyNote(emptyMelody(), Number.NaN, 69, 400).melody;
    expect(melody.notes).toHaveLength(0);
  });
});

describe('melodyNotesInRange — мелодия в ритме петли', () => {
  it('нота звучит на своём месте в каждом круге цикла', () => {
    const melody = put(emptyMelody(), 1100, 69, 400);
    // Цикл: 1000…2000 мс. Нота на 1100 — фаза 100, значит 1100 и 3100.
    const scheduled = melodyNotesInRange(melody, 1000, 1000, 1000, 3200);

    expect(scheduled.map((note) => note.timeMs)).toEqual([1100, 2100, 3100]);
    expect(scheduled[0]?.midi).toBe(69);
  });

  it('нота не переживает свой круг', () => {
    const melody = recordMelodyNote(emptyMelody(), 1100, 69, 5000).melody;
    const scheduled = melodyNotesInRange(melody, 1000, 1000, 1000, 1200);

    expect(scheduled[0]?.durationMs).toBe(900);
  });

  it('без замкнутого цикла мелодия молчит', () => {
    const melody = put(emptyMelody(), 1100, 69, 400);
    expect(melodyNotesInRange(melody, 1000, 0, 1000, 2000)).toEqual([]);
  });

  it('пустое окно — пусто', () => {
    const melody = put(emptyMelody(), 1100, 69, 400);
    expect(melodyNotesInRange(melody, 1000, 1000, 2000, 1000)).toEqual([]);
  });
});

describe('recordMelodyNote — аккорд штриха', () => {
  it('две ноты рядом и разной высоты сливаются в аккорд', () => {
    let melody = put(emptyMelody(), 1000, 64, 400);
    melody = put(melody, 1020, 69, 400);

    expect(melody.notes).toHaveLength(1);
    expect(melody.notes[0]?.midis).toEqual([64, 69]);
    expect(melody.notes[0]?.atMs).toBe(1000);
    expect(melody.notes[0]?.durationMs).toBe(420);
  });

  it('одна высота рядом — та же струна, ноты не сливаются', () => {
    let melody = put(emptyMelody(), 1000, 69, 400);
    melody = put(melody, 1020, 69, 400);

    expect(melody.notes).toHaveLength(1);
    expect(melody.notes[0]?.midis).toBeUndefined();
  });

  it('дальше окна штриха — отдельные ноты', () => {
    let melody = put(emptyMelody(), 1000, 64, 400);
    melody = put(melody, 1200, 69, 400);

    expect(melody.notes).toHaveLength(2);
    expect(melody.notes[0]?.midis).toBeUndefined();
  });

  it('третья струна добавляется к уже записанному аккорду', () => {
    let melody = put(emptyMelody(), 1000, 64, 400);
    melody = put(melody, 1010, 69, 400);
    melody = put(melody, 1040, 71, 300);

    expect(melody.notes).toHaveLength(1);
    expect(melody.notes[0]?.midis).toEqual([64, 69, 71]);
  });

  it('аккорд звучит всеми высотами в каждом круге цикла', () => {
    let melody = put(emptyMelody(), 1100, 64, 400);
    melody = put(melody, 1120, 69, 400);

    const scheduled = melodyNotesInRange(melody, 1000, 1000, 2100, 2200);

    // В цикле 1000…2000 нота стоит на фазе 100: в следующем круге — 2100,
    // и звучат ОБЕ высоты штриха.
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0]?.midis).toEqual([64, 69]);
    expect(scheduled[0]?.timeMs).toBe(2100);
  });
});

describe('recordMelodyNote — окно замены по времени, не по сетке', () => {
  it('нота ближе 60 мс заменяет, дальше — добавляется', () => {
    const base = put(emptyMelody(), 1000, 69, 300);
    const replaced = recordMelodyNote(base, 1040, 71, 300);
    expect(replaced.melody.notes).toHaveLength(1);
    expect(replaced.melody.notes[0]?.midi).toBe(71);

    const added = recordMelodyNote(base, 1080, 71, 300);
    expect(added.melody.notes).toHaveLength(2);
  });
});
