import { describe, expect, it } from 'vitest';

import {
  chordDegreeFor,
  chordForPosition,
  chordSectorCount,
  scaleTriad,
} from '~/domain/harmony/scaleChords';

const PENT = { kind: 'pentatonic', tonic: 0 } as const;

describe('аккорды от лада: колесо секторов', () => {
  it('секторов — по ступеням лада', () => {
    expect(chordSectorCount({ kind: 'pentatonic', tonic: 0 })).toBe(5);
    expect(chordSectorCount({ kind: 'major', tonic: 0 })).toBe(7);
    expect(chordSectorCount({ kind: 'free', tonic: 0 })).toBe(0);
  });

  it('трезвучия ступеней пентатоники', () => {
    // I: ступени 0, 2, 4 → 57, 61, 66.
    expect(scaleTriad(PENT, 0)).toEqual([57, 61, 66]);
    // III: ступень 3 (7 пт) → 64; 5 → 69; 7 → 73.
    expect(scaleTriad(PENT, 3)).toEqual([64, 69, 73]);
    // Тоника другой тоники: +2 полутона от до.
    expect(scaleTriad({ kind: 'pentatonic', tonic: 2 }, 0)).toEqual([59, 63, 68]);
  });

  it('свободный лад аккордов не имеет', () => {
    expect(scaleTriad({ kind: 'free', tonic: 0 }, 0)).toBeNull();
    expect(chordForPosition(0.3, 0.3, { kind: 'free', tonic: 0 })).toBeNull();
  });

  it('сектор — по углу от центра колеса: тоника вверху, по часовой', () => {
    // Центр колеса смещён (CHORD_CENTER_X = 0.75): «верх колеса» — 0.75.
    expect(chordDegreeFor(0.75, 1.0, PENT)).toBe(0);
    // Справа от центра — четверть круга: пентатоника 5 секторов → 1.
    expect(chordDegreeFor(1.0, 0.5, PENT)).toBe(1);
    // Внизу колеса — половина круга (0.5·5 = 2.5 → сектор 2).
    expect(chordDegreeFor(0.75, 0.0, PENT)).toBe(2);
    // В мажоре 7 секторов: правый центр = 0.25·7 = 1.75 → сектор 1.
    expect(chordDegreeFor(1.0, 0.5, { kind: 'major', tonic: 0 })).toBe(1);
    // Край круга не выпадает за последний сектор.
    expect(chordDegreeFor(1.0, 1.0, PENT)).toBeLessThan(5);
  });

  it('позиция даёт готовый аккорд; мусор — null', () => {
    // Низ-слева: левее центра и ниже — угол в нижней левой четверти.
    const chord = chordForPosition(0.2, 0.8, PENT);
    expect(chord).not.toBeNull();
    expect(chord).toHaveLength(3);
    expect(chordForPosition(Number.NaN, 0.5, PENT)).toBeNull();
  });
});
