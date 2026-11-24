import { describe, expect, it } from 'vitest';

import { DEFAULT_PITCH_TUNE } from '~/domain/audio/pitchTracker';
import { createMicAdapter, pitchToUnit } from '~/infrastructure/adapters/micAdapter';

describe('micAdapter — объявление каналов', () => {
  it('объявляет пять каналов: четыре оси и один триггер', () => {
    const adapter = createMicAdapter();
    const channels = adapter.capabilities.map((c) => c.channel);

    expect(channels).toContain('mic.pitch');
    expect(channels).toContain('mic.level');
    expect(channels).toContain('mic.centroid');
    expect(channels).toContain('mic.breath');
    expect(channels).toContain('mic.hit');

    const hit = adapter.capabilities.find((c) => c.channel === 'mic.hit');
    expect(hit?.kind).toBe('trigger');
    const pitch = adapter.capabilities.find((c) => c.channel === 'mic.pitch');
    expect(pitch?.kind).toBe('axis');
  });

  it('идентификатор источника по умолчанию — mic', () => {
    expect(createMicAdapter().id).toBe('mic');
    expect(createMicAdapter({ sourceId: 'mic2' }).id).toBe('mic2');
  });
});

describe('micAdapter — шкала высоты', () => {
  it('нижняя граница диапазона даёт ноль, верхняя — единицу', () => {
    const lowest = 69 + 12 * Math.log2(DEFAULT_PITCH_TUNE.minHz / 440);
    const highest = 69 + 12 * Math.log2(DEFAULT_PITCH_TUNE.maxHz / 440);

    expect(pitchToUnit(lowest, DEFAULT_PITCH_TUNE)).toBeCloseTo(0, 6);
    expect(pitchToUnit(highest, DEFAULT_PITCH_TUNE)).toBeCloseTo(1, 6);
  });

  it('середина диапазона даёт половину шкалы', () => {
    const lowest = 69 + 12 * Math.log2(DEFAULT_PITCH_TUNE.minHz / 440);
    const highest = 69 + 12 * Math.log2(DEFAULT_PITCH_TUNE.maxHz / 440);
    const middle = (lowest + highest) / 2;

    expect(pitchToUnit(middle, DEFAULT_PITCH_TUNE)).toBeCloseTo(0.5, 6);
  });

  it('значения вне диапазона обрезаются', () => {
    expect(pitchToUnit(0, DEFAULT_PITCH_TUNE)).toBe(0);
    expect(pitchToUnit(127, DEFAULT_PITCH_TUNE)).toBe(1);
  });

  it('вырожденный диапазон не даёт NaN', () => {
    const broken = { ...DEFAULT_PITCH_TUNE, minHz: 1000, maxHz: 1000 };
    expect(pitchToUnit(60, broken)).toBe(0);
  });
});
