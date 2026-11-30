import { describe, expect, it } from 'vitest';

import type { SessionRhythm, SessionState } from '~/application/session';
import { emptyLoop } from '~/domain/pattern/loop';
import { buildTimingReport } from '~/domain/timing/grade';
import { rhythmPanelView } from '~/presentation/rhythmPanel';

const makeRhythm = (overrides: Partial<SessionRhythm> = {}): SessionRhythm => ({
  pattern: emptyLoop(1),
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

describe('панель ритма', () => {
  it('без темпа — честно «темп не определён»', () => {
    const view = rhythmPanelView(makeState(makeRhythm()));
    expect(view.bpmText).toBe('темп не определён');
    expect(view.confidenceText).toContain('стучи');
  });

  it('определённый темп — число и уверенность', () => {
    const view = rhythmPanelView(makeState(makeRhythm({ detectedBpm: 118.4, tempoConfidence: 0.9 })));
    expect(view.bpmText).toBe('118 BPM');
    expect(view.confidenceText).toBe('уверенно');
  });

  it('неуверенный темп — «качается»', () => {
    const view = rhythmPanelView(makeState(makeRhythm({ detectedBpm: 100, tempoConfidence: 0.3 })));
    expect(view.confidenceText).toBe('темп качается');
  });

  it('догадка о стиле называет стиль и причину', () => {
    const view = rhythmPanelView(makeState(makeRhythm({
      styleGuess: { style: 'swing', confidence: 0.8, reason: 'длинная-короткая пара, 2:1' },
    })));
    expect(view.guessText).toContain('Шафу');
    expect(view.guessText).toContain('2:1');
  });

  it('переключатель: пять стилей, активный отмечен', () => {
    const view = rhythmPanelView(makeState(makeRhythm({ style: 'swing' })));
    expect(view.styles).toHaveLength(5);
    const active = view.styles.filter((style) => style.active);
    expect(active).toHaveLength(1);
    expect(active[0]?.id).toBe('swing');
  });

  it('шаги лупа помечены, доли отмечены', () => {
    const view = rhythmPanelView(makeState(makeRhythm({
      // Замкнутый цикл: удар на 500 мс от начала — это четвёртая доля.
      pattern: { ...emptyLoop(1), cycleStartMs: 0, cycleMs: 1000, hits: [{ atMs: 500, strength: 0.6 }] },
    })));
    // Панель показывает ДЛИНУ ЦИКЛА, а не фиксированный такт: цикл длиной
    // 1 с — это восемь шестнадцатых.
    expect(view.steps).toHaveLength(8);
    expect(view.steps[4]).toEqual({ filled: true, strength: 0.6, isBeat: true });
    expect(view.steps[5]?.filled).toBe(false);
  });

  it('отчёт и вердикт последнего удара', () => {
    const view = rhythmPanelView(makeState(makeRhythm({
      lastHit: { verdict: 'tight', deltaMs: 12, kind: 'kick' },
      report: buildTimingReport([10, 20]),
    })));
    expect(view.hitText).toBe('точно 12 мс');
    expect(view.reportText).toContain('в ритме 2/2');
  });
});
