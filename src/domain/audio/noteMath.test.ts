import { describe, expect, it } from 'vitest';

import {
  A4_HZ,
  A4_MIDI,
  centsBetween,
  centsFromMidi,
  hzToMidi,
  midiScaleFromHz,
  midiToHz,
  midiToUnit,
  noteName,
  quantizeMidi,
  unitToMidi,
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

describe('noteMath — шкала высоты', () => {
  const MIN_MIDI = 50.3829;
  const MAX_MIDI = 99.0782;

  it('границы по частотам совпадают с MIDI тех же частот', () => {
    const scale = midiScaleFromHz(150, 2500);
    expect(scale.min).toBeCloseTo(hzToMidi(150), 9);
    expect(scale.max).toBeCloseTo(hzToMidi(2500), 9);
  });

  it('нижняя граница шкалы даёт ноль, верхняя — единицу', () => {
    expect(midiToUnit(MIN_MIDI, MIN_MIDI, MAX_MIDI)).toBeCloseTo(0, 9);
    expect(midiToUnit(MAX_MIDI, MIN_MIDI, MAX_MIDI)).toBeCloseTo(1, 9);
  });

  it('середина шкалы даёт половину', () => {
    const middle = (MIN_MIDI + MAX_MIDI) / 2;
    expect(midiToUnit(middle, MIN_MIDI, MAX_MIDI)).toBeCloseTo(0.5, 9);
  });

  it('значения вне шкалы обрезаются', () => {
    expect(midiToUnit(0, MIN_MIDI, MAX_MIDI)).toBe(0);
    expect(midiToUnit(127, MIN_MIDI, MAX_MIDI)).toBe(1);
  });

  it('битая шкала даёт ноль, а не NaN', () => {
    expect(midiToUnit(60, 70, 70)).toBe(0);
    expect(midiToUnit(60, Number.NaN, 70)).toBe(0);
  });

  it('обратное преобразование возвращает ту же MIDI-ноту', () => {
    for (const midi of [MIN_MIDI + 0.01, 60, 69, 74.5, MAX_MIDI - 0.01]) {
      expect(unitToMidi(midiToUnit(midi, MIN_MIDI, MAX_MIDI), MIN_MIDI, MAX_MIDI)).toBeCloseTo(
        midi,
        9,
      );
    }
  });

  it('битая шкала в обратном преобразовании даёт NaN', () => {
    expect(Number.isNaN(unitToMidi(0.5, 70, 70))).toBe(true);
    expect(Number.isNaN(unitToMidi(0.5, 60, Number.NaN))).toBe(true);
  });
});

describe('noteMath — отклонение от ступени', () => {
  it('четверть тона — это 25 центов', () => {
    expect(centsFromMidi(69.25)).toBeCloseTo(25, 9);
  });

  it('знак говорит о направлении', () => {
    expect(centsFromMidi(68.75)).toBeCloseTo(-25, 9);
  });

  it('точно на ступени отклонения нет', () => {
    expect(centsFromMidi(69)).toBeCloseTo(0, 9);
  });

  it('нечисловая нота даёт NaN', () => {
    expect(Number.isNaN(centsFromMidi(Number.NaN))).toBe(true);
  });
});
