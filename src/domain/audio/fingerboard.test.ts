import { describe, expect, it } from 'vitest';

import { fingerStopOffsetMidi, STOP_COUNT } from '~/domain/audio/fingerboard';

const pentatonicC = { kind: 'pentatonic' as const, tonic: 0 };
const free = { kind: 'free' as const, tonic: 0 };

describe('fingerStopOffsetMidi — гриф виолончели', () => {
  it('пять позиций: открытая и четыре пальца', () => {
    expect(STOP_COUNT).toBe(5);
  });

  it('открытая струна — без сдвига', () => {
    expect(fingerStopOffsetMidi(pentatonicC, 60, 0)).toBe(0);
    expect(fingerStopOffsetMidi(pentatonicC, 60, -1)).toBe(0);
  });

  it('пальцы дают СОСЕДНИЕ ступени лада от базы', () => {
    // База C4 (60): ступени пентатоники вверх — D (+2), E (+4), G (+7), A (+9).
    expect(fingerStopOffsetMidi(pentatonicC, 60, 1)).toBe(2);
    expect(fingerStopOffsetMidi(pentatonicC, 60, 2)).toBe(4);
    expect(fingerStopOffsetMidi(pentatonicC, 60, 3)).toBe(7);
    expect(fingerStopOffsetMidi(pentatonicC, 60, 4)).toBe(9);
  });

  it('сдвиг считается ОТ базы, а не от тоники', () => {
    // База A4 (69, ступень лада): +1 ступень — вверх к C5 (+3).
    expect(fingerStopOffsetMidi(pentatonicC, 69, 1)).toBe(3);
  });

  it('база между ступенями прилипает, пальцы считаются от прилипшей', () => {
    // 61 прилипает к 60; палец 1 → 62 (D) → сдвиг +2 от базы 60.
    expect(fingerStopOffsetMidi(pentatonicC, 61, 1)).toBe(2);
  });

  it('переход через октаву: от A4 ступени вверх считаются по ладу', () => {
    // Лестница пентатоники от A4: C5 (+3), D5 (+5), E5 (+7), G5 (+10) —
    // четвёртый палец даёт G5, а не октаву: октава — это ПЯТЬ ступеней.
    expect(fingerStopOffsetMidi(pentatonicC, 69, 1)).toBe(3);
    expect(fingerStopOffsetMidi(pentatonicC, 69, 4)).toBe(10);
  });

  it('свободный режим: гриф молчит, высота непрерывна', () => {
    expect(fingerStopOffsetMidi(free, 60, 2)).toBe(0);
  });

  it('нечисловая база — без сдвига', () => {
    expect(fingerStopOffsetMidi(pentatonicC, Number.NaN, 2)).toBe(0);
  });

  it('номер пальца зажимается в диапазон грифа', () => {
    expect(fingerStopOffsetMidi(pentatonicC, 60, 99)).toBe(
      fingerStopOffsetMidi(pentatonicC, 60, 4),
    );
  });
});
