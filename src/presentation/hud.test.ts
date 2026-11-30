import { describe, expect, it } from 'vitest';

import type { SessionNote, SessionState } from '~/application/session';
import type { SessionRhythm } from '~/application/session';
import { emptyLoop } from '~/domain/pattern/loop';
import { buildTimingReport } from '~/domain/timing/grade';
import { hudView } from '~/presentation/hud';

/** Типографский минус: в тесте он записан кодом, чтобы не потеряться при копировании. */
const MINUS = '\u2212';

const makeNote = (overrides: Partial<SessionNote> = {}): SessionNote => ({
  midi: 69,
  name: 'A4',
  cents: 0,
  ...overrides,
});

const makeRhythm = (overrides: Partial<SessionRhythm> = {}): SessionRhythm => ({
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
  ...overrides,
});

const makeState = (overrides: Partial<SessionState> = {}): SessionState => ({
  mode: 'idle',
  channels: new Map<string, number>(),
  note: null,
  notes: [],
  log: [],
  params: new Map<string, number>(),
  sources: new Map<string, boolean>(),
  points: new Map<string, readonly { x: number; y: number; z: number }[]>(),
  rhythm: makeRhythm(),
  ...overrides,
});

describe('представление индикатора', () => {
  it('без ноты показывает прочерк', () => {
    const view = hudView(makeState());
    expect(view.noteText).toBe('—');
  });

  it('показывает имя ноты и центы', () => {
    const view = hudView(makeState({ note: makeNote({ name: 'A4', cents: 12 }) }));
    expect(view.noteText).toBe('A4 +12¢');
    expect(view.centsText).toBe('+12¢');
  });

  it('нулевые центы остаются без знака', () => {
    const view = hudView(makeState({ note: makeNote({ cents: 0 }) }));
    expect(view.centsText).toBe('0¢');
  });

  it('отрицательные центы получают знак минус', () => {
    const view = hudView(makeState({ note: makeNote({ cents: -7 }) }));
    expect(view.centsText).toBe(`${MINUS}7¢`);
    expect(view.noteText).toBe(`A4 ${MINUS}7¢`);
  });

  it('дробные центы округляются до целых', () => {
    const view = hudView(makeState({ note: makeNote({ cents: 12.4 }) }));
    expect(view.centsText).toBe('+12¢');
  });

  it('уровень берётся из канала микрофона', () => {
    const view = hudView(
      makeState({ channels: new Map<string, number>([['mic.level', 0.42]]) }),
    );
    expect(view.level).toBeCloseTo(0.42);
  });

  it('без канала уровня показывает ноль', () => {
    const view = hudView(makeState({ channels: new Map<string, number>([['other', 0.9]]) }));
    expect(view.level).toBe(0);
  });

  it('уровень обрезается в 0…1', () => {
    const view = hudView(
      makeState({ channels: new Map<string, number>([['mic.level', 1.5]]) }),
    );
    expect(view.level).toBe(1);
  });

  it('последний удар и луп видны, а без лупа строки пустые', () => {
    const empty = hudView(makeState());
    expect(empty.hitText).toBe('');
    expect(empty.loopText).toBe('');

    const withLoop = hudView(makeState({
      rhythm: makeRhythm({
        lastHit: { verdict: 'tight', deltaMs: 12, kind: 'kick' },
        pattern: {
          ...emptyLoop(2),
          hits: [{ atMs: 0, strength: 1 }, { atMs: 500, strength: 1 }, { atMs: 1000, strength: 1 }],
        },
      }),
    }));
    expect(withLoop.hitText).toBe('точно 12 мс');
    expect(withLoop.loopText).toBe('луп: 3 удара · 120 BPM');
  });

  it('в строке лупа виден стиль ритма', () => {
    const withStyle = makeState({
      rhythm: {
        ...makeRhythm(),
        pattern: { ...emptyLoop(2), hits: [{ atMs: 0, strength: 1 }] },
        style: 'swing',
      },
    });
    expect(hudView(withStyle).loopText).toBe('луп: 1 удар · 120 BPM · Шафу');
  });

  it('статус звука: притих — подсказка, работает — молчание', () => {
    expect(hudView(makeState(), { audioStatus: 'suspended' }).statusText).toContain('нажми');
    expect(hudView(makeState(), { audioStatus: 'closed' }).statusText).toContain('перезагрузи');
    expect(hudView(makeState(), { audioStatus: 'running' }).statusText).toBe('');
  });

  it('кнопка «замкнуть» есть, пока цикл открыт', () => {
    const open = makeState({
      rhythm: makeRhythm({
        pattern: { ...emptyLoop(1), hits: [{ atMs: 0, strength: 1 }] },
      }),
    });
    expect(hudView(open).canCloseLoop).toBe(true);

    const closed = makeState({
      rhythm: makeRhythm({
        pattern: {
          ...emptyLoop(1),
          cycleStartMs: 0,
          cycleMs: 1000,
          hits: [{ atMs: 0, strength: 1 }],
        },
      }),
    });
    expect(hudView(closed).canCloseLoop).toBe(false);
  });

  it('в режиме ожидания кнопка предлагает включить микрофон', () => {
    expect(hudView(makeState({ mode: 'idle' })).buttonText).toBe('Включить микрофон');
  });

  it('во время слушания кнопка предлагает выключить', () => {
    expect(hudView(makeState({ mode: 'listening' })).buttonText).toBe('Выключить');
  });

  it('во время запуска кнопка не предлагает ни включить, ни выключить', () => {
    expect(hudView(makeState({ mode: 'starting' })).buttonText).toBe('Включаю…');
  });

  it('в логе видно последнее сообщение', () => {
    const view = hudView(makeState({ log: ['первое', 'второе'] }));
    expect(view.logText).toBe('второе');
  });

  it('пустой журнал даёт пустую строку', () => {
    expect(hudView(makeState()).logText).toBe('');
  });
});
