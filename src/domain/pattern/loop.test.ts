import { describe, expect, it } from 'vitest';

import type { GridSpec } from '~/domain/grid/types';
import {
  DEFAULT_GRID,
  emptyLoop,
  hitsInRange,
  reanchorPattern,
  recordHit,
  stepCoordinates,
  stepsInLoop,
} from '~/domain/pattern/loop';

/** Сетка без свинга: 120 BPM, 4/4, шестнадцатые — шаг 125 мс. */
const GRID: GridSpec = { ...DEFAULT_GRID, swing: 0 };

/** Ожидаемый удар: шаг, сила и микро-тайминг (смещение от шага). */
const hit = (step: number, strength = 1, offsetMs = 0) => ({ step, strength, offsetMs });

describe('emptyLoop', () => {
  it('создаёт пустой луп заданной длины', () => {
    const loop = emptyLoop(2, GRID);
    expect(loop.bars).toBe(2);
    expect(loop.hits).toEqual([]);
    expect(stepsInLoop(loop)).toBe(32);
  });

  it('нечисловая длина — один такт', () => {
    expect(emptyLoop(Number.NaN, GRID).bars).toBe(1);
  });
});

describe('recordHit', () => {
  it('привязывает удар к ближайшему шагу', () => {
    const loop = emptyLoop(1, GRID);
    const result = recordHit(loop, 130, 0.8);

    expect(result?.step.index).toBe(1);
    expect(result?.deltaMs).toBeCloseTo(5);
    expect(result?.pattern.hits).toEqual([hit(1, 0.8, 5)]);
  });

  it('удар до нуля часов попадает в шаг конца лупа, а не в минус', () => {
    const loop = emptyLoop(1, GRID);
    // −100 мс — ближайший шаг −1 (−125 мс), который в кольце — шаг 15.
    const result = recordHit(loop, -100, 1);

    expect(result?.pattern.hits).toEqual([hit(15, 1, 25)]);
  });

  it('удар в тот же шаг заменяет прежний', () => {
    let loop = emptyLoop(1, GRID);
    loop = recordHit(loop, 125, 0.2)?.pattern ?? loop;
    const result = recordHit(loop, 130, 0.9);

    expect(result?.pattern.hits).toEqual([hit(1, 0.9, 5)]);
  });

  it('сила обрезается в 0…1, нечисловая — ноль', () => {
    const loop = emptyLoop(1, GRID);
    expect(recordHit(loop, 0, 2)?.pattern.hits[0]?.strength).toBe(1);
    expect(recordHit(loop, 0, -0.5)?.pattern.hits[0]?.strength).toBe(0);
    expect(recordHit(loop, 0, Number.NaN)?.pattern.hits[0]?.strength).toBe(0);
  });

  it('нечисловое время — null', () => {
    expect(recordHit(emptyLoop(1, GRID), Number.NaN, 1)).toBeNull();
    expect(recordHit(emptyLoop(1, GRID), Number.POSITIVE_INFINITY, 1)).toBeNull();
  });
});

describe('hitsInRange', () => {
  it('планирует удар в окне его шага', () => {
    const loop = { grid: GRID, bars: 1, hits: [hit(2, 0.6)] };
    const scheduled = hitsInRange(loop, 200, 400);

    expect(scheduled).toEqual([{ step: 2, timeMs: 250, strength: 0.6 }]);
  });

  it('повторяет луп по кольцу', () => {
    const loop = { grid: GRID, bars: 1, hits: [hit(0, 1)] };
    // Период лупа — 16 шагов × 125 мс = 2000 мс.
    const scheduled = hitsInRange(loop, 1990, 2010);

    expect(scheduled).toEqual([{ step: 0, timeMs: 2000, strength: 1 }]);
  });

  it('не планирует удары вне окна', () => {
    const loop = { grid: GRID, bars: 1, hits: [hit(0, 1), hit(4, 1)] };
    expect(hitsInRange(loop, 300, 400)).toEqual([]);
    expect(hitsInRange(loop, 500, 500)).toEqual([]);
  });

  it('пустое или вывернутое окно — пусто', () => {
    const loop = { grid: GRID, bars: 1, hits: [hit(0, 1)] };
    expect(hitsInRange(loop, Number.NaN, 100)).toEqual([]);
    expect(hitsInRange(loop, 100, Number.NaN)).toEqual([]);
    expect(hitsInRange(loop, 400, 200)).toEqual([]);
  });
});

describe('stepCoordinates', () => {
  it('шаг 0 — начало лупа', () => {
    expect(stepCoordinates(0)).toEqual({ bar: 0, beat: 0, step: 0 });
  });

  it('шаг 5 — вторая доля, второй шаг', () => {
    expect(stepCoordinates(5)).toEqual({ bar: 0, beat: 1, step: 1 });
  });

  it('шаг 17 — второй такт', () => {
    expect(stepCoordinates(17)).toEqual({ bar: 1, beat: 0, step: 1 });
  });
});


describe('reanchorPattern — пересчёт петли под новый темп', () => {
  it('удар переезжает на тот же момент времени', () => {
    // Старая сетка: 120 BPM, шаг 125 мс. Удар шага 4 — это 500 мс.
    const oldGrid: GridSpec = { ...DEFAULT_GRID, bpm: 120 };
    const newGrid: GridSpec = { ...DEFAULT_GRID, bpm: 60 };
    const pattern = { grid: oldGrid, bars: 1, hits: [{ step: 4, strength: 0.8, offsetMs: 0 }] };

    const moved = reanchorPattern({ ...pattern, grid: newGrid }, oldGrid);

    // Новый шаг вдвое длиннее: шаг 4 → шаг 2 (250 мс — те же 500 мс).
    expect(moved.hits[0]?.step).toBe(2);
    expect(moved.hits[0]?.strength).toBe(0.8);
  });

  it('микро-тайминг сохраняется: человек играл так же', () => {
    const oldGrid: GridSpec = { ...DEFAULT_GRID, bpm: 120 };
    const newGrid: GridSpec = { ...DEFAULT_GRID, bpm: 90 };
    const pattern = {
      grid: oldGrid,
      bars: 1,
      hits: [{ step: 4, strength: 0.8, offsetMs: -30 }],
    };

    const moved = reanchorPattern({ ...pattern, grid: newGrid }, oldGrid);

    expect(moved.hits[0]?.offsetMs).toBe(-30);
  });

  it('сетка не изменилась — петля трогать нечего', () => {
    const pattern = { grid: DEFAULT_GRID, bars: 1, hits: [{ step: 4, strength: 0.8 }] };
    expect(reanchorPattern(pattern, DEFAULT_GRID)).toBe(pattern);
  });
});
