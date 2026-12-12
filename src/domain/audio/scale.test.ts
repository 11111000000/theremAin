import { describe, expect, it } from 'vitest';

import { snapMidi, snapMidiStable } from '~/domain/audio/scale';

const pentatonicC = { kind: 'pentatonic' as const, tonic: 0 };
const majorD = { kind: 'major' as const, tonic: 2 };

describe('snapMidi', () => {
  it('нота на ступени остаётся на месте', () => {
    // C4 = 60, E4 = 64 — ступени C-пентатоники.
    expect(snapMidi(60, pentatonicC)).toBe(60);
    expect(snapMidi(64, pentatonicC)).toBe(64);
    expect(snapMidi(67, pentatonicC)).toBe(67); // G
  });

  it('нота между ступенями прилипает к ближайшей', () => {
    // 61 (C♯) ближе к 60, 66 (F♯) ближе к 67.
    expect(snapMidi(61, pentatonicC)).toBe(60);
    expect(snapMidi(66, pentatonicC)).toBe(67);
  });

  it('октава сохраняется: 72 (C5) не уезжает в октаву ниже', () => {
    expect(snapMidi(72, pentatonicC)).toBe(72);
    expect(snapMidi(73, pentatonicC)).toBe(72);
  });

  it('при ничьей берётся нижняя ступень', () => {
    // 61 ровно посередине 60 (до) и 62 (ре): обе ступени пентатоники.
    expect(snapMidi(61, pentatonicC)).toBe(60);
    // 63 — посередине 62 (ре) и 64 (ми): ничья → нижняя.
    expect(snapMidi(63, pentatonicC)).toBe(62);
  });

  it('тоника сдвигает ступени: ре-мажор', () => {
    // D4 = 62 — тоника; в ре-мажоре 63 (ре♯/ми♭) — между ступенями.
    expect(snapMidi(62, majorD)).toBe(62);
    expect(snapMidi(63, majorD)).toBe(62);
    // 61 в ре-мажоре — САМА ступень (до♯ = VII ступень), не трогается.
    expect(snapMidi(61, majorD)).toBe(61);
  });

  it('free не трогает ноту вовсе', () => {
    const free = { kind: 'free' as const, tonic: 0 };
    expect(snapMidi(61, free)).toBe(61);
    expect(snapMidi(66.4, free)).toBe(66.4);
  });

  it('нечисловая нота возвращается как есть', () => {
    expect(snapMidi(Number.NaN, pentatonicC)).toBe(Number.NaN);
  });
});

describe('snapMidiStable — прилипание с гистерезисом', () => {
  it('дрожь у ступени не мигает: в мёртвой зоне держится прежняя нота', () => {
    // Прежняя нота 60; дрожь 60.2/60.3 — внутри гистерезиса 0.35.
    expect(snapMidiStable(60.3, pentatonicC, 60)).toBe(60);
    expect(snapMidiStable(59.8, pentatonicC, 60)).toBe(60);
  });

  it('движение больше гистерезиса переключает и прилипает', () => {
    // 60.5 — уже за пределом 0.35 от прежней 60: прилипает к ближайшей (60),
    // но и 61.5 → 62 (ре) — переключение происходит.
    expect(snapMidiStable(60.4, pentatonicC, 60)).toBe(60);
    expect(snapMidiStable(61.5, pentatonicC, 60)).toBe(62);
    // 64.4 — далеко от прежней 60: прилип к 64 (ми).
    expect(snapMidiStable(64.4, pentatonicC, 60)).toBe(64);
  });

  it('без памяти первый кадр прилипает сразу', () => {
    expect(snapMidiStable(66.2, pentatonicC, null)).toBe(67);
  });

  it('free проходит насквозь: микро-высота без залипания', () => {
    const free = { kind: 'free' as const, tonic: 0 };
    expect(snapMidiStable(60.1, free, 60)).toBe(60.1);
    expect(snapMidiStable(60.9, free, 60)).toBe(60.9);
  });
});
