import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createStepScheduler } from '~/infrastructure/audio/scheduler';

/** Окно, отданное планировщиком владельцу. */
type Window = readonly [number, number];

describe('createStepScheduler', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('первый тик планирует окно от «сейчас» до горизонта', () => {
    const clock = 0;
    const windows: Window[] = [];
    const scheduler = createStepScheduler({ nowMs: () => clock, onWindow: (from, to) => windows.push([from, to]) });

    scheduler.start();

    expect(windows).toEqual([[0, 120]]);
    scheduler.stop();
  });

  it('следующие окна начинаются там, где кончилось прошлое', () => {
    let clock = 0;
    const windows: Window[] = [];
    const scheduler = createStepScheduler({ nowMs: () => clock, onWindow: (from, to) => windows.push([from, to]) });

    scheduler.start();
    clock = 25;
    vi.advanceTimersByTime(25);
    clock = 50;
    vi.advanceTimersByTime(25);

    expect(windows).toEqual([
      [0, 120],
      [120, 145],
      [145, 170],
    ]);
    scheduler.stop();
  });

  it('опоздавшие шаги пропускаются, а не догоняются залпом', () => {
    let clock = 0;
    const windows: Window[] = [];
    const scheduler = createStepScheduler({ nowMs: () => clock, onWindow: (from, to) => windows.push([from, to]) });

    scheduler.start();
    clock = 1000;
    vi.advanceTimersByTime(25);

    expect(windows).toEqual([
      [0, 120],
      [1000, 1120],
    ]);
    scheduler.stop();
  });

  it('после остановки окна не выдаются, рестарт — с чистого окна', () => {
    let clock = 0;
    const windows: Window[] = [];
    const scheduler = createStepScheduler({ nowMs: () => clock, onWindow: (from, to) => windows.push([from, to]) });

    scheduler.start();
    scheduler.stop();
    vi.advanceTimersByTime(100);
    expect(windows).toHaveLength(1);

    clock = 500;
    scheduler.start();
    expect(windows).toEqual([[0, 120], [500, 620]]);
    scheduler.stop();
  });

  it('повторный старт — пустой номер', () => {
    const clock = 0;
    const windows: Window[] = [];
    const scheduler = createStepScheduler({ nowMs: () => clock, onWindow: (from, to) => windows.push([from, to]) });

    scheduler.start();
    scheduler.start();
    expect(windows).toHaveLength(1);
    scheduler.stop();
  });

  it('битые часы пропускают тик, но не ломают планировщик', () => {
    let clock: number = Number.NaN;
    const windows: Window[] = [];
    const scheduler = createStepScheduler({ nowMs: () => clock, onWindow: (from, to) => windows.push([from, to]) });

    scheduler.start();
    clock = 10;
    vi.advanceTimersByTime(25);

    expect(windows).toEqual([[10, 130]]);
    scheduler.stop();
  });
});
