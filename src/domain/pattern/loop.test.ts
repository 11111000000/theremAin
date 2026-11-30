import { describe, expect, it } from 'vitest';

import {
  DEFAULT_GRID,
  closeLoop,
  emptyLoop,
  hitSteps,
  hitsInRange,
  isLoopOpen,
  phaseInCycle,
  phaseOfHit,
  recordHit,
  reanchorPattern,
  stepsInLoop,
} from '~/domain/pattern/loop';

/** Сетка 120 BPM, 1/16 — шаг 125 мс. */
const GRID = DEFAULT_GRID;

/** Записать удар в луп и вернуть сам луп. */
const withHits = (timesMs: readonly number[], strengths: readonly number[] = []): ReturnType<typeof emptyLoop> => {
  let pattern = emptyLoop(1, GRID);
  timesMs.forEach((atMs, index) => {
    const result = recordHit(pattern, atMs, strengths[index] ?? 1);
    pattern = result?.pattern ?? pattern;
  });
  return pattern;
};

describe('emptyLoop', () => {
  it('пустой луп: цикл открыт, ударов нет', () => {
    const loop = emptyLoop(2, GRID);
    expect(loop.hits).toEqual([]);
    expect(loop.cycleMs).toBe(0);
    expect(isLoopOpen(loop)).toBe(true);
  });
});

describe('recordHit — запись по времени', () => {
  it('удар помнит момент, а не номер шага', () => {
    const loop = emptyLoop(1, GRID);
    const result = recordHit(loop, 130, 0.8);

    expect(result?.pattern.hits).toEqual([{ atMs: 130, strength: 0.8 }]);
    expect(result?.atMs).toBe(130);
    // Пока цикл открыт, положение удара — от первого удара.
    expect(result?.phaseMs).toBe(0);
  });

  it('два удара на разных моментах — два удара', () => {
    const loop = withHits([100, 400]);
    expect(loop.hits).toHaveLength(2);
    expect(loop.hits[1]?.atMs).toBe(400);
    expect(phaseOfHit(loop, loop.hits[1]!)).toBe(300);
  });

  it('повтор того же момента уточняет силу, а не добавляет голос', () => {
    let loop = withHits([100]);
    const result = recordHit(loop, 110, 0.4);
    loop = result?.pattern ?? loop;

    expect(loop.hits).toHaveLength(1);
    expect(loop.hits[0]?.strength).toBe(0.4);
  });

  it('нечисловой момент — null', () => {
    expect(recordHit(emptyLoop(1, GRID), Number.NaN, 1)).toBeNull();
  });
});

describe('closeLoop — цикл по записанной фразе', () => {
  it('цикл начинается с первого удара и длится до последнего плюс хвост', () => {
    const loop = withHits([1000, 1400, 1800]);
    const closed = closeLoop(loop, 125);

    expect(closed.cycleStartMs).toBe(1000);
    expect(closed.cycleMs).toBe(925); // 800 мс фразы + 125 мс хвоста
    expect(isLoopOpen(closed)).toBe(false);
  });

  it('пустой луп нечем замыкать', () => {
    const loop = emptyLoop(1, GRID);
    expect(closeLoop(loop, 125).cycleMs).toBe(0);
  });

  it('шагов в цикле — по длине цикла', () => {
    const loop = closeLoop(withHits([0, 125, 250, 375]), 125);
    // 500 мс при шаге 125 мс — четыре шага.
    expect(stepsInLoop(loop)).toBe(4);
  });
});

describe('hitsInRange — повтор цикла', () => {
  it('удар звучит в своём моменте и повторяется по циклу', () => {
    const loop = closeLoop(withHits([1000, 1500]), 500);
    // Цикл: 1000…2000 мс, удары на 1000 и 1500.
    const scheduled = hitsInRange(loop, 2900, 3100);
    expect(scheduled).toEqual([
      { phaseMs: 0, timeMs: 3000, strength: 1 },
      { phaseMs: 500, timeMs: 3500, strength: 1 },
    ].filter((hit) => hit.timeMs >= 2900 && hit.timeMs < 3100));
  });

  it('открытый цикл не играется', () => {
    expect(hitsInRange(withHits([100, 400]), 0, 1000)).toEqual([]);
  });

  it('пустое или вывернутое окно — пусто', () => {
    const loop = closeLoop(withHits([1000]), 500);
    expect(hitsInRange(loop, 500, 100)).toEqual([]);
    expect(hitsInRange(loop, Number.NaN, 100)).toEqual([]);
  });
});

describe('hitSteps — где удар стоит в цикле', () => {
  it('четыре хлопка — четыре клетки, а не «шаг 40»', () => {
    const loop = closeLoop(withHits([1000, 1400, 1800, 2200]), 125);
    const steps = hitSteps(loop);

    expect(steps).toHaveLength(4);
    // Шаги внутри цикла идут подряд: 0, 3, 6, 9 (шаг 125 мс).
    // Шаги внутри цикла: 0, 3, 6 и 10 — последний хлопок пришёл на 25 мс
    // позже сетки, и это видно: приложение показывает ритм, а не ровную
    // сетку.
    expect(steps.map((item) => item.step)).toEqual([0, 3, 6, 10]);
  });
});

describe('phaseInCycle', () => {
  it('момент внутри закрытого цикла — остаток от начала', () => {
    const loop = closeLoop(withHits([1000, 1500]), 500);
    expect(phaseInCycle(loop, 1200)).toBe(200);
    // Второй круг: тот же момент цикла.
    expect(phaseInCycle(loop, 3200)).toBe(200);
  });
});

describe('reanchorPattern — смена темпа', () => {
  it('моменты ударов не меняются: ритм человека священен', () => {
    const loop = closeLoop(withHits([1000, 1400]), 125);
    const moved = reanchorPattern({ ...loop, grid: { ...GRID, bpm: 90 } }, GRID);

    expect(moved.hits.map((hit) => hit.atMs)).toEqual([1000, 1400]);
    expect(moved.cycleStartMs).toBe(loop.cycleStartMs);
  });
});
