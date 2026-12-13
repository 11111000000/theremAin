import { describe, expect, it } from 'vitest';

import {
  bandAtHeight,
  midiOfHeight,
  rulerBands,
  travelToBoundaryPercent,
} from '~/presentation/pitchRuler';
import type { ScaleSetting } from '~/domain/audio/scale';

/** Спан виолончели: E3..A4, как в привязке cello. */
const SPAN = { min: 52, max: 69 };

describe('линейка высоты', () => {
  it('пентатоника даёт восемь полос от E3 до A4, рука выше — нота ниже', () => {
    const setting: ScaleSetting = { kind: 'pentatonic', tonic: 0 };
    const bands = rulerBands(setting, SPAN);
    expect(bands.map((band) => band.name)).toEqual([
      'E3', 'G3', 'A3', 'C4', 'D4', 'E4', 'G4', 'A4',
    ]);
    // Верх линейки — рука выше: первая полоса начинается с 1.
    expect(bands[0]?.from).toBe(1);
    // Низ линейки — рука ниже: последняя полоса кончается в 0.
    expect(bands[bands.length - 1]?.to).toBe(0);
  });

  it('точка руки между границами сидит в своей полосе', () => {
    const setting: ScaleSetting = { kind: 'pentatonic', tonic: 0 };
    // height 1: рука выше — E3; height 0: рука ниже — A4.
    expect(bandAtHeight(1, setting, SPAN)?.name).toBe('E3');
    expect(bandAtHeight(0, setting, SPAN)?.name).toBe('A4');
    // 0.95 руки — midi 52.85, между границей E3 (0.912) и верхом: E3.
    expect(bandAtHeight(0.95, setting, SPAN)?.name).toBe('E3');
    // 0.90 руки — за границей: G3.
    expect(bandAtHeight(0.9, setting, SPAN)?.name).toBe('G3');
  });

  it('до границы остаётся измеримый ход руки', () => {
    const setting: ScaleSetting = { kind: 'pentatonic', tonic: 0 };
    const travel = travelToBoundaryPercent(0.95, setting, SPAN);
    expect(travel).not.toBeNull();
    // Граница E3/G3 на 0.912: от 0.95 осталось ~3.8% хода.
    expect(travel ?? 0).toBeGreaterThan(3);
    expect(travel ?? 0).toBeLessThan(5);
    // В середине полосы ход до границы больше.
    const mid = travelToBoundaryPercent(0.97, setting, SPAN) ?? 0;
    expect(mid).toBeGreaterThan((travel ?? 0) - 0.01);
  });

  it('свободный лад линеек не имеет: высота непрерывна', () => {
    const setting: ScaleSetting = { kind: 'free', tonic: 0 };
    expect(rulerBands(setting, SPAN)).toEqual([]);
    expect(bandAtHeight(0.5, setting, SPAN)).toBeNull();
    expect(travelToBoundaryPercent(0.5, setting, SPAN)).toBeNull();
  });

  it('хроматика даёт по полосе на полутон спана', () => {
    const setting: ScaleSetting = { kind: 'chromatic', tonic: 0 };
    expect(rulerBands(setting, SPAN)).toHaveLength(18);
  });

  it('инверсия спана: рука выше — midi ниже', () => {
    expect(midiOfHeight(1, SPAN)).toBe(52);
    expect(midiOfHeight(0, SPAN)).toBe(69);
    expect(midiOfHeight(0.5, SPAN)).toBeCloseTo(60.5);
  });
});
