import { describe, expect, it } from 'vitest';

import { DEFAULT_GRID } from '~/domain/pattern/loop';
import {
  emptyMelody,
  melodyNoteCount,
  melodyNotesInRange,
  recordMelodyNote,
} from '~/domain/melody/loop';

describe('recordMelodyNote — запись ноты', () => {
  it('нота помнит момент, высоту и длительность', () => {
    const melody = recordMelodyNote(emptyMelody(), 1000, 69, 400, DEFAULT_GRID);

    expect(melody.notes).toEqual([{ atMs: 1000, midi: 69, durationMs: 400 }]);
    expect(melodyNoteCount(melody)).toBe(1);
  });

  it('переигранный момент заменяет ноту, а не добавляет вторую', () => {
    let melody = recordMelodyNote(emptyMelody(), 1000, 69, 400, DEFAULT_GRID);
    melody = recordMelodyNote(melody, 1010, 72, 300, DEFAULT_GRID);

    expect(melody.notes).toHaveLength(1);
    expect(melody.notes[0]?.midi).toBe(72);
  });

  it('две разные ноты — две записи', () => {
    let melody = recordMelodyNote(emptyMelody(), 1000, 69, 400, DEFAULT_GRID);
    melody = recordMelodyNote(melody, 1400, 72, 400, DEFAULT_GRID);

    expect(melody.notes).toHaveLength(2);
  });

  it('битые значения не попадают в мелодию', () => {
    const melody = recordMelodyNote(emptyMelody(), Number.NaN, 69, 400, DEFAULT_GRID);
    expect(melody.notes).toHaveLength(0);
  });
});

describe('melodyNotesInRange — мелодия в ритме петли', () => {
  it('нота звучит на своём месте в каждом круге цикла', () => {
    const melody = recordMelodyNote(emptyMelody(), 1100, 69, 400, DEFAULT_GRID);
    // Цикл: 1000…2000 мс. Нота на 1100 — фаза 100, значит 1100 и 3100.
    const scheduled = melodyNotesInRange(melody, 1000, 1000, 1000, 3200);

    expect(scheduled.map((note) => note.timeMs)).toEqual([1100, 2100, 3100]);
    expect(scheduled[0]?.midi).toBe(69);
  });

  it('нота не переживает свой круг', () => {
    const melody = recordMelodyNote(emptyMelody(), 1100, 69, 5000, DEFAULT_GRID);
    const scheduled = melodyNotesInRange(melody, 1000, 1000, 1000, 1200);

    expect(scheduled[0]?.durationMs).toBe(900);
  });

  it('без замкнутого цикла мелодия молчит', () => {
    const melody = recordMelodyNote(emptyMelody(), 1100, 69, 400, DEFAULT_GRID);
    expect(melodyNotesInRange(melody, 1000, 0, 1000, 2000)).toEqual([]);
  });

  it('пустое окно — пусто', () => {
    const melody = recordMelodyNote(emptyMelody(), 1100, 69, 400, DEFAULT_GRID);
    expect(melodyNotesInRange(melody, 1000, 1000, 2000, 1000)).toEqual([]);
  });
});
