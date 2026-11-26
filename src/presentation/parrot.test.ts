import { describe, expect, it } from 'vitest';

import type { ParrotState } from '~/application/parrotMode';
import { generatePhrase } from '~/domain/parrot/phrase';
import { parrotView } from '~/presentation/parrot';

const makeState = (overrides: Partial<ParrotState> = {}): ParrotState => ({
  phase: 'idle',
  phrase: null,
  round: 0,
  report: null,
  ...overrides,
});

describe('представление «Повторяй»', () => {
  it('в idle — приглашение и восемь пустых долей', () => {
    const view = parrotView(makeState());
    expect(view.phaseText).toContain('Новая фраза');
    expect(view.beats).toHaveLength(8);
    expect(view.beats.every((beat) => !beat)).toBe(true);
    expect(view.reportText).toBe('');
    expect(view.buttonText).toBe('Новая фраза');
  });

  it('в demo — «Слушай», доли фразы подсвечены', () => {
    const view = parrotView(makeState({ phase: 'demo', phrase: generatePhrase(1) }));
    expect(view.phaseText).toBe('Слушай…');
    expect(view.beats.filter((beat) => beat)).toHaveLength(6);
    expect(view.beats[0]).toBe(true); // первая доля всегда ударная
    expect(view.buttonText).toBe('Новая фраза');
  });

  it('в listen — «Повтори!», кнопка заблокирована текстом попытки', () => {
    const view = parrotView(makeState({ phase: 'listen', phrase: generatePhrase(1) }));
    expect(view.phaseText).toBe('Повтори!');
    expect(view.buttonText).toBe('Идёт попытка…');
  });

  it('отчёт показывает доли, точность и вердикт', () => {
    const view = parrotView(makeState({
      phase: 'done',
      phrase: generatePhrase(1),
      report: {
        hits: 5,
        matched: 6,
        total: 5,
        hitRate: 1,
        meanAbsDeltaMs: 18.4,
        p90AbsDeltaMs: 30,
        bestStreak: 5,
        byVerdict: { tight: 5, early: 0, late: 0, off: 0 },
        matchedBeats: 5,
        expectedBeats: 6,
        passed: false,
      },
    }));

    expect(view.reportText).toContain('доли 5/6');
    expect(view.reportText).toContain('точность 18 мс');
    expect(view.reportText).toContain('не сдано');
    expect(view.passed).toBe(false);
  });
});
