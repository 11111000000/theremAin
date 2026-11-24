import { describe, expect, it } from 'vitest';

import type { SessionNote, SessionState } from '~/application/session';
import { hudView } from '~/presentation/hud';

/** Типографский минус: в тесте он записан кодом, чтобы не потеряться при копировании. */
const MINUS = '\u2212';

const makeNote = (overrides: Partial<SessionNote> = {}): SessionNote => ({
  midi: 69,
  name: 'A4',
  cents: 0,
  ...overrides,
});

const makeState = (overrides: Partial<SessionState> = {}): SessionState => ({
  mode: 'idle',
  channels: new Map<string, number>(),
  note: null,
  notes: [],
  log: [],
  params: new Map<string, number>(),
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
