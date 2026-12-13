import { describe, expect, it } from 'vitest';

import {
  initialBowMotionState,
  initialHandVibratoState,
  measureBowMotion,
  measureHandVibrato,
} from '~/infrastructure/vision/handGesture';
import type { HandMeasurements } from '~/infrastructure/vision/handGeometry';

const measurement = (overrides: Partial<HandMeasurements> = {}): HandMeasurements => ({
  height: 0.5,
  palmX: 0.5,
  depth: 0.5,
  openness: 1,
  pinchDistance: 1,
  fingerStop: 0,
  ...overrides,
});

describe('measureBowMotion', () => {
  it('still hand is silent', () => {
    let state = initialBowMotionState();
    let motion = { speed: 0, active: false };
    for (let index = 0; index < 8; index += 1) {
      const result = measureBowMotion(measurement(), index * 16, state);
      motion = result.motion;
      state = result.state;
    }

    expect(motion.active).toBe(false);
    expect(motion.speed).toBe(0);
  });

  it('bow movement becomes active and speed follows motion', () => {
    let state = initialBowMotionState();
    let motion = { speed: 0, active: false };
    for (let index = 0; index < 10; index += 1) {
      const result = measureBowMotion(
        measurement({ palmX: 0.5 + index * 0.04 }),
        index * 16,
        state,
      );
      motion = result.motion;
      state = result.state;
    }

    expect(motion.active).toBe(true);
    expect(motion.speed).toBeGreaterThan(0.2);
  });

  it('stopped bow releases silence after a short pause', () => {
    let state = initialBowMotionState();
    let motion = { speed: 0, active: true };
    for (let index = 0; index < 10; index += 1) {
      const result = measureBowMotion(
        measurement({ palmX: 0.5 + index * 0.04 }),
        index * 16,
        state,
      );
      motion = result.motion;
      state = result.state;
    }
    expect(motion.active).toBe(true);

    // Разворот гребка: полсекунды медленного движения — звук ДЕРЖИТСЯ
    // (базовая громкость), не «пшикает».
    for (let index = 10; index < 30; index += 1) {
      const result = measureBowMotion(measurement(), index * 16, state);
      motion = result.motion;
      state = result.state;
    }
    expect(motion.active).toBe(true);
    expect(motion.speed).toBeGreaterThan(0);

    // Смычок остановлен надолго — настоящая тишина.
    for (let index = 30; index < 60; index += 1) {
      const result = measureBowMotion(measurement(), index * 16, state);
      motion = result.motion;
      state = result.state;
    }
    expect(motion.active).toBe(false);
    expect(motion.speed).toBe(0);
  });
});

describe('measureHandVibrato', () => {
  it('detects a five hertz hand tremor', () => {
    let state = initialHandVibratoState();
    let vibrato = { depth: 0, rateHz: 5.5 };
    for (let index = 0; index < 60; index += 1) {
      const tMs = index * 16;
      const height = 0.5 + 0.015 * Math.sin((2 * Math.PI * 5 * tMs) / 1000);
      const result = measureHandVibrato(height, tMs, state);
      vibrato = result.vibrato;
      state = result.state;
    }

    expect(vibrato.depth).toBeGreaterThan(0.08);
    expect(vibrato.rateHz).toBeGreaterThan(3);
    expect(vibrato.rateHz).toBeLessThan(8);
  });

  it('slow pitch movement is not treated as vibrato', () => {
    let state = initialHandVibratoState();
    let vibrato = { depth: 0, rateHz: 5.5 };
    for (let index = 0; index < 60; index += 1) {
      const height = 0.35 + index * 0.002;
      const result = measureHandVibrato(height, index * 16, state);
      vibrato = result.vibrato;
      state = result.state;
    }

    expect(vibrato.depth).toBe(0);
  });
});
