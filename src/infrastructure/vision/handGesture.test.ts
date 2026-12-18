import { describe, expect, it } from 'vitest';

import {
  initialBowMotionState,
  initialHandVibratoState,
  measureBowMotion,
  measureHandVibrato,
  initialBendState,
  measureBend,
} from '~/infrastructure/vision/handGesture';
import type { HandMeasurements } from '~/infrastructure/vision/handGeometry';

const measurement = (overrides: Partial<HandMeasurements> = {}): HandMeasurements => ({
  height: 0.5,
  palmX: 0.5,
  fingerRock: 0.5,
  bendAngle: 0,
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
    for (let index = 0; index < 25; index += 1) {
      const result = measureBowMotion(measurement(), index * 16, state, 0);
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
        state, 0,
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
        state, 0,
      );
      motion = result.motion;
      state = result.state;
    }
    // Остановленный смычок: рука ОСТАЁТСЯ на месте (не телепортируется) —
    // rawSpeed падает в ноль, сглаженная скорость гаснет за ~4 кадра
    // (удержание 0) — тишина без послезвучия.
    for (let index = 10; index < 30; index += 1) {
      const result = measureBowMotion(measurement({ palmX: 0.86 }), index * 16, state, 0);
      motion = result.motion;
      state = result.state;
    }
    expect(motion.active).toBe(false);
    expect(motion.speed).toBe(0);
  });
});

describe('гребок туда-сюда — ровный уровень', () => {
  it('на разворотах громкость не проваливается', () => {
    let state = initialBowMotionState();
    let minLevel = 1;
    let t = 0;
    for (let stroke = 0; stroke < 12; stroke += 1) {
      for (let i = 0; i < 15; i += 1) {
        t += 16;
        const phase = i / 15;
        const x = stroke % 2 === 0 ? 0.3 + phase * 0.4 : 0.7 - phase * 0.4;
        const result = measureBowMotion(measurement({ palmX: x }), t, state, 0);
        state = result.state;
        if (result.motion.active && stroke > 0 && i > 2 && i < 12) {
          minLevel = Math.min(minLevel, result.motion.speed);
        }
      }
    }
    expect(minLevel).toBeGreaterThan(0.3);
  });

  it('остановка надолго — тишина', () => {
    let state = initialBowMotionState();
    let t = 0;
    for (let i = 0; i < 12; i += 1) {
      t += 16;
      const result = measureBowMotion(measurement({ palmX: 0.3 + i * 0.03 }), t, state, 0);
      state = result.state;
    }
    expect(state.active).toBe(true);
    for (let i = 0; i < 60; i += 1) {
      t += 16;
      const result = measureBowMotion(measurement({ palmX: 0.62 }), t, state, 0);
      state = result.state;
    }
    expect(state.active).toBe(false);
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

describe('бенд с вратами', () => {
  it('случайное движение не включает бенд: якорь следует за рукой', () => {
    let state = initialBendState();
    // Нажатие: точка отсчёта — текущий угол пальца.
    ({ state } = measureBend(1, 0.3, state));
    // Мелкая дрожь: до врат (~0.22 рад) не дотягивает — бенда нет.
    for (const angle of [0.35, 0.25, 0.33]) {
      const result = measureBend(1, angle, state);
      expect(result.bend).toBe(0);
      state = result.state;
    }
    expect(state.engaged).toBe(false);
  });

  it('заметное качание включает бенд, возврат выключает', () => {
    let state = initialBendState();
    ({ state } = measureBend(1, 0.3, state));
    // Качание на 0.3 рад — за вратами: бенд включился и сразу слышен.
    const on = measureBend(1, 0.6, state);
    expect(on.state.engaged).toBe(true);
    expect(on.bend).toBeCloseTo((0.3 - 0.18) / (0.45 - 0.18), 6);
    // Вернул почти прямо — гистерезис выключает.
    const off = measureBend(1, 0.38, on.state);
    expect(off.bend).toBe(0);
    expect(off.state.engaged).toBe(false);
  });

  it('смена пальца и отпускание сбрасывают точку отсчёта', () => {
    let state = initialBendState();
    ({ state } = measureBend(1, 0.3, state));
    const other = measureBend(2, 0.4, state);
    expect(other.bend).toBe(0);
    expect(other.state.stop).toBe(2);
    const released = measureBend(0, 0.4, other.state);
    expect(released.bend).toBe(0);
    expect(released.state).toEqual(initialBendState());
  });
});
