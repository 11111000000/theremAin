import { describe, expect, it } from 'vitest';

import {
  A4_HZ,
  A4_MIDI,
  centsBetween,
  hzToMidi,
  midiToHz,
  noteName,
  quantizeMidi,
} from '~/domain/audio/noteMath';

describe('noteMath — MIDI и частота', () => {
  it('ля первой октавы (A4) — это MIDI 69 и 440 Гц', () => {
    expect(A4_MIDI).toBe(69);
    expect(A4_HZ).toBe(440);
    expect(midiToHz(A4_MIDI)).toBeCloseTo(440, 9);
  });

  it('ля малой октавы (A3) — это MIDI 57 и 220 Гц', () => {
    // Русская и международная нотации называют октавы по-разному: «ля малой
    // октавы» в русской — это A3, а в международной конвенции (которой
    // пользуется noteName) A3 — это «ля малой октавы» лишь при MIDI 57.
    // Путаница между ними сдвигает ноты на целую октаву, поэтому тест
    // называет обе.
    expect(midiToHz(57)).toBeCloseTo(220, 9);
    expect(noteName(57)).toBe('A3');
  });

  it('октава выше — вдвое выше частота', () => {
    expect(midiToHz(A4_MIDI + 12)).toBeCloseTo(880, 9);
    expect(midiToHz(A4_MIDI - 12)).toBeCloseTo(220, 9);
  });

  it('полутон — это множитель 2^(1/12)', () => {
    expect(midiToHz(A4_MIDI + 1) / A4_HZ).toBeCloseTo(2 ** (1 / 12), 9);
  });

  it('обратное преобразование возвращает ту же MIDI-ноту', () => {
    for (const midi of [36, 50.39, 69, 81, 99.07]) {
      expect(hzToMidi(midiToHz(midi))).toBeCloseTo(midi, 9);
    }
  });

  it('частота вне музыкального диапазона даёт NaN, а не ноль', () => {
    expect(Number.isNaN(hzToMidi(0))).toBe(true);
    expect(Number.isNaN(hzToMidi(-100))).toBe(true);
  });
});

describe('noteMath — имя ноты', () => {
  it('ля первой октавы — A4', () => {
    expect(noteName(69)).toBe('A4');
  });

  it('средняя нота фортепиано — C4', () => {
    expect(noteName(60)).toBe('C4');
    expect(noteName(61)).toBe('C#4');
    expect(noteName(59)).toBe('B3');
  });

  it('дробная нота округляется до ступени', () => {
    expect(noteName(69.4)).toBe('A4');
    expect(noteName(69.6)).toBe('A#4');
  });

  it('нечисловая нота не превращается в «A0»', () => {
    expect(noteName(Number.NaN)).toBe('—');
    expect(noteName(Number.POSITIVE_INFINITY)).toBe('—');
  });
});

describe('noteMath — центы', () => {
  it('полутон — это 100 центов', () => {
    expect(centsBetween(440, midiToHz(70))).toBeCloseTo(100, 6);
  });

  it('знак говорит о направлении', () => {
    expect(centsBetween(midiToHz(70), 440)).toBeCloseTo(-100, 6);
  });

  it('нечисловая частота даёт NaN', () => {
    expect(Number.isNaN(centsBetween(0, 440))).toBe(true);
  });
});

describe('noteMath — округление ноты', () => {
  it('округляет до ближайшей ступени', () => {
    expect(quantizeMidi(69.4)).toBe(69);
    expect(quantizeMidi(69.5)).toBe(70);
  });

  it('NaN не превращается в ноль', () => {
    expect(Number.isNaN(quantizeMidi(Number.NaN))).toBe(true);
  });
});
