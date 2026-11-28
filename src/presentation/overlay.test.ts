import { describe, expect, it } from 'vitest';

import type { SessionRhythm, SessionState } from '~/application/session';
import { emptyLoop } from '~/domain/pattern/loop';
import type { LoopPattern } from '~/domain/pattern/types';
import { buildTimingReport } from '~/domain/timing/grade';
import { rhythmView } from '~/presentation/overlay';

const patternWithHits = (hits: readonly { step: number; strength: number }[]): LoopPattern => ({
  ...emptyLoop(1),
  hits,
});

const makeRhythm = (overrides: Partial<SessionRhythm> = {}): SessionRhythm => ({
  pattern: emptyLoop(1),
  lastHit: null,
  report: buildTimingReport([]),
  tempoBpm: 120,
  recording: true,
  playheadMs: 0,
  ...overrides,
});

const makeState = (rhythm: SessionRhythm): SessionState => ({
  mode: 'listening',
  channels: new Map<string, number>(),
  note: null,
  notes: [],
  log: [],
  params: new Map<string, number>(),
  sources: new Map<string, boolean>(),
  points: new Map<string, readonly { x: number; y: number; z: number }[]>(),
  rhythm,
});

describe('представление ритма', () => {
  it('пустой луп — все клетки пустые и текст «ударов пока нет»', () => {
    const view = rhythmView(makeState(makeRhythm()));

    expect(view.steps).toHaveLength(16);
    expect(view.steps.every((step) => !step.filled)).toBe(true);
    expect(view.hitText).toBe('—');
    expect(view.reportText).toBe('ударов пока нет');
  });

  it('удары зажигают свои шаги, доли помечены', () => {
    const view = rhythmView(
      makeState(makeRhythm({ pattern: patternWithHits([{ step: 4, strength: 0.5 }]) })),
    );

    expect(view.steps[4]).toEqual({ filled: true, strength: 0.5, isBeat: true });
    expect(view.steps[5]).toEqual({ filled: false, strength: 0, isBeat: false });
    expect(view.steps.filter((step) => step.isBeat)).toHaveLength(4);
  });

  it('вердикты переводятся в слова с величиной', () => {
    expect(
      rhythmView(makeState(makeRhythm({ lastHit: { verdict: 'tight', deltaMs: 12 } }))).hitText,
    ).toBe('точно 12 мс');
    expect(
      rhythmView(makeState(makeRhythm({ lastHit: { verdict: 'early', deltaMs: -45 } }))).hitText,
    ).toBe('раньше 45 мс');
    expect(
      rhythmView(makeState(makeRhythm({ lastHit: { verdict: 'late', deltaMs: 60 } }))).hitText,
    ).toBe('позже 60 мс');
    expect(
      rhythmView(makeState(makeRhythm({ lastHit: { verdict: 'off', deltaMs: 140 } }))).hitText,
    ).toBe('мимо 140 мс');
  });

  it('отчёт показывает попадания и среднюю ошибку', () => {
    const view = rhythmView(
      makeState(makeRhythm({ report: buildTimingReport([10, 20, 30, 140]) })),
    );

    expect(view.reportText).toBe('в ритме 3/4 · ошибка 50 мс');
  });

  it('луп из двух тактов — 32 шага', () => {
    const view = rhythmView(makeState(makeRhythm({ pattern: emptyLoop(2) })));
    expect(view.steps).toHaveLength(32);
  });
});
