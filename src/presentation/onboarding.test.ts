import { describe, expect, it } from 'vitest';

import type { SessionRhythm, SessionState } from '~/application/session';
import { emptyLoop } from '~/domain/pattern/loop';
import { buildTimingReport } from '~/domain/timing/grade';
import { FIRST_HINT_TEXT, firstHintView } from '~/presentation/onboarding';

const makeState = (overrides: Partial<SessionState> = {}): SessionState => {
  const rhythm: SessionRhythm = {
    pattern: emptyLoop(2),
    lastHit: null,
    report: buildTimingReport([]),
    tempoBpm: 120,
    detectedBpm: null,
    tempoConfidence: 0,
    styleGuess: null,
    style: 'straight',
    recording: true,
    playheadMs: 0,
  melodyNotes: 0,
  };
  return {
    mode: 'idle',
    channels: new Map<string, number>(),
    note: null,
    notes: [],
    log: [],
    params: new Map<string, number>(),
    sources: new Map<string, boolean>(),
  points: new Map<string, readonly { x: number; y: number; z: number }[]>(),
    rhythm,
    ...overrides,
  };
};

describe('первая подсказка', () => {
  it('на первом запуске видна и говорит про руки', () => {
    const view = firstHintView(makeState(), true);
    expect(view.visible).toBe(true);
    expect(view.text).toBe(FIRST_HINT_TEXT);
    expect(view.text).toContain('руками');
  });

  it('после первого звука исчезает сама', () => {
    const withNote = makeState({
      note: { midi: 69, name: 'A4', cents: 0 },
    });
    expect(firstHintView(withNote, true).visible).toBe(false);
  });

  it('после первого удара тоже исчезает', () => {
    const withHit = makeState({
      rhythm: {
        pattern: { ...emptyLoop(2), hits: [{ atMs: 0, strength: 1 }] },
        lastHit: null,
        report: buildTimingReport([]),
        tempoBpm: 120,
        detectedBpm: null,
        tempoConfidence: 0,
        styleGuess: null,
        style: 'straight',
        recording: true,
        playheadMs: 0,
  melodyNotes: 0,
      },
    });
    expect(firstHintView(withHit, true).visible).toBe(false);
  });

  it('на втором запуске не показывается вовсе', () => {
    expect(firstHintView(makeState(), false).visible).toBe(false);
  });
});
