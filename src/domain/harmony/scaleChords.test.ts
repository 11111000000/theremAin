import { describe, expect, it } from 'vitest';

import { chordDegreeFor, chordForPosition, scaleTriad } from '~/domain/harmony/scaleChords';

describe('аккорды от лада', () => {
  it('трезвучие тоники пентатоники: ступени 0, 2 и 4 лада', () => {
    // Пентатоника от до: ступени 0,2,4,7,9 → I = 57, 61, 66.
    expect(scaleTriad({ kind: 'pentatonic', tonic: 0 }, 0)).toEqual([57, 61, 66]);
  });

  it('IV и V строятся от своих ступеней с октавным переносом', () => {
    // IV: ступень 3 (7 пт) → 64; ступень 5 → октавная тоника 69; 7 → 73.
    expect(scaleTriad({ kind: 'pentatonic', tonic: 0 }, 3)).toEqual([64, 69, 73]);
    // V: ступень 4 (9 пт) → 66; 6 → 71; 8 → 76.
    expect(scaleTriad({ kind: 'pentatonic', tonic: 0 }, 4)).toEqual([66, 71, 76]);
  });

  it('свободный лад аккордов не имеет', () => {
    expect(scaleTriad({ kind: 'free', tonic: 0 }, 0)).toBeNull();
    expect(chordForPosition(0.3, 0.3, { kind: 'free', tonic: 0 })).toBeNull();
  });

  it('квадранты: дом внизу, вверх и вправо — напряжение', () => {
    expect(chordDegreeFor(0.2, 0.2)).toBe(0); // I — низ-слева
    expect(chordDegreeFor(0.2, 0.8)).toBe(3); // IV — влево-вверх
    expect(chordDegreeFor(0.8, 0.2)).toBe(4); // V — вправо-вниз
    expect(chordDegreeFor(0.8, 0.8)).toBe(5); // vi — вправо-вверх
  });

  it('позиция даёт готовый аккорд; мусор — null', () => {
    const chord = chordForPosition(0.2, 0.8, { kind: 'pentatonic', tonic: 0 });
    expect(chord).toEqual([64, 69, 73]);
    expect(chordForPosition(Number.NaN, 0.5, { kind: 'pentatonic', tonic: 0 })).toBeNull();
  });
});
