import { describe, expect, it } from 'vitest';

import {
  fieldMarker,
  handOrb,
  loopStatusText,
  noteY,
  patchRows,
  playheadX,
  soundingNote,
  spectrumCurve,
  stageLayout,
  stepX,
  rainbowHue,
} from '~/presentation/stage';
import { createRegistry } from '~/application/registry';
import { createDefaultParamBank } from '~/domain/params/bank';
import type { SessionState } from '~/application/session';
import type { Point3 } from '~/domain/bus/types';
import { emptyLoop } from '~/domain/pattern/loop';
import { buildTimingReport } from '~/domain/timing/grade';

const makeState = (overrides: {
  params?: ReadonlyMap<string, number>;
  note?: SessionState['note'];
  rhythm?: Partial<SessionState['rhythm']>;
} = {}): SessionState => ({
  mode: 'idle',
  channels: new Map<string, number>(),
  note: overrides.note ?? null,
  notes: [],
  log: [],
  params: overrides.params ?? new Map<string, number>(),
  sources: new Map<string, boolean>(),
  rhythm: {
    pattern: emptyLoop(2),
    lastHit: null,
    report: buildTimingReport([]),
    melodyNotes: 0,
    tempoBpm: 120,
    detectedBpm: null,
    tempoConfidence: 0,
    styleGuess: null,
    style: 'straight',
    recording: false,
    playheadMs: 0,
    ...overrides.rhythm,
  },
  points: new Map<string, readonly Point3[]>(),
});

describe('сцена', () => {
  const layout = stageLayout(720, 320);

  it('радуга: чем выше нота, тем дальше цвет по спектру', () => {
    // Окно виолончели E3(52)…A4(69): низ — красный (0°), верх — пурпур (300°).
    expect(rainbowHue(52)).toBe(0);
    expect(rainbowHue(60.5)).toBeCloseTo(150, 6);
    expect(rainbowHue(69)).toBe(300);
    // Вне окна — по краям радуги, а не мимо шкалы.
    expect(rainbowHue(40)).toBe(0);
    expect(rainbowHue(90)).toBe(300);
    expect(rainbowHue(null)).toBeNull();
    expect(rainbowHue(undefined)).toBeNull();
  });

  it('раскладка: поле слева, таймлайн справа, без наложения', () => {
    expect(layout.field.x).toBe(0);
    expect(layout.timeline.x).toBeGreaterThan(layout.field.width);
    expect(layout.timeline.width).toBeGreaterThan(0);
  });

  it('нота выше — точка выше на экране', () => {
    const low = fieldMarker(55, 0, layout.field, { min: 50, max: 100 });
    const high = fieldMarker(85, 0, layout.field, { min: 50, max: 100 });
    expect(high.y).toBeLessThan(low.y);
  });

  it('громкость двигает точку вправо', () => {
    const quiet = fieldMarker(70, 0.1, layout.field, { min: 50, max: 100 });
    const loud = fieldMarker(70, 0.9, layout.field, { min: 50, max: 100 });
    expect(loud.x).toBeGreaterThan(quiet.x);
  });

  it('без ноты точка не «горит»', () => {
    expect(fieldMarker(null, 0.5, layout.field, { min: 50, max: 100 }).active).toBe(false);
    expect(fieldMarker(70, 0.5, layout.field, { min: 50, max: 100 }).active).toBe(true);
  });

  it('шаги таймлайна идут слева направо', () => {
    const first = stepX(0, 32, layout.timeline);
    const last = stepX(31, 32, layout.timeline);
    expect(first).toBeLessThan(last);
    expect(last).toBeLessThanOrEqual(layout.timeline.x + layout.timeline.width);
  });

  it('орба руки: поднятая рука — выше, правая и левая не совпадают', () => {
    const up = handOrb(1, 'right', layout.field);
    const down = handOrb(0, 'right', layout.field);
    const left = handOrb(0.5, 'left', layout.field);
    expect(up.y).toBeLessThan(down.y);
    // Правая — справа: центр звука совпадает с правой рукой.
    expect(up.x).toBeGreaterThan(left.x);
  });

  it('орба руки без сигнала тускнеет к полу', () => {
    const orb = handOrb(undefined, 'right', layout.field);
    expect(orb.active).toBe(false);
    expect(orb.y).toBeGreaterThan(layout.field.y + layout.field.height - 30);
  });

  it('Y ноты совпадает с Y точки: гармония и голос на одном поле', () => {
    expect(noteY(70, layout.field, { min: 50, max: 100 }))
      .toBeCloseTo(fieldMarker(70, 0, layout.field, { min: 50, max: 100 }).y, 6);
  });

  it('спектр рисуется линией: пик выше тишины', () => {
    const bounds = { x: 0, y: 0, width: 200, height: 100 };
    const quiet = spectrumCurve(new Array(64).fill(0), bounds);
    const loud = spectrumCurve(new Array(64).fill(255), bounds);

    expect(quiet.length).toBeGreaterThan(1);
    expect(loud[0]!.y).toBeLessThan(quiet[0]!.y);
    // Точки идут слева направо.
    expect(loud[0]!.x).toBeLessThan(loud[loud.length - 1]!.x);
  });

  it('пустой спектр — пустая линия', () => {
    expect(spectrumCurve([], { x: 0, y: 0, width: 100, height: 100 })).toEqual([]);
  });

  it('бегунок идёт от начала к концу цикла', () => {
    const start = playheadX(0, 4000, layout.timeline);
    const mid = playheadX(2000, 4000, layout.timeline);
    const end = playheadX(4000, 4000, layout.timeline);
    expect(start).toBeLessThan(mid);
    expect(mid).toBeLessThan(end);
  });
});

describe('патч источник → параметр', () => {
  const registry = createRegistry();
  const params = createDefaultParamBank();

  it('строки патча строятся по включённым привязкам', () => {
    const rows = patchRows(registry, params, new Map());
    expect(rows.length).toBeGreaterThan(0);
    const pitch = rows.find((row) => row.from === 'right.height');
    expect(pitch?.to).toBe('Высота голоса');
    expect(pitch?.isAction).toBe(false);
  });

  it('живое значение параметра попадает в строку', () => {
    // value = 56.82 — текущее значение параметра высоты (MIDI).
    const rows = patchRows(registry, params, new Map([['voice.pitch', 56.82]]));
    expect(rows.find((row) => row.from === 'right.height')?.value).toBeCloseTo(56.82, 6);
    expect(rows.find((row) => row.from === 'right.openness')?.value).toBeNull();
  });

  it('триггерная привязка помечена отдельным типом строки', () => {
    const enabledActionRegistry = {
      ...registry,
      actionBindings: [{ ...registry.actionBindings[0]!, enabled: true }],
    };
    const rows = patchRows(enabledActionRegistry, params, new Map());
    const action = rows.find((row) => row.isAction);
    expect(action?.from).toBe('right.pinch');
    expect(action?.to).toBe('перкуссия');
  });

  it('звучащая нота: применённый параметр важнее оси', () => {
    const byPitch = soundingNote(makeState({
      params: new Map([['voice.pitch', 69]]),
      note: { midi: 60, name: 'C4', cents: 0 },
    }));
    expect(byPitch?.text).toBe('A4');

    const byAxis = soundingNote(makeState({
      note: { midi: 60, name: 'C4', cents: 7 },
    }));
    expect(byAxis?.text).toBe('C4');
    expect(byAxis?.cents).toBe(7);

    expect(soundingNote(makeState())).toBeNull();
  });

  it('статус лупа объясняет, что происходит с ритмом', () => {
    const empty = loopStatusText(makeState().rhythm);
    expect(empty).toContain('ЛУП ВЫКЛЮЧЕН');

    const open = loopStatusText(makeState({
      rhythm: {
        recording: true,
        pattern: { ...emptyLoop(2), hits: [{ atMs: 100, strength: 1 }] },
      },
    }).rhythm);
    expect(open).toContain('ЗАПИСЫВАЮ');

    const closed = loopStatusText(makeState({
      rhythm: { pattern: { ...emptyLoop(2), cycleMs: 2000, cycleStartMs: 0, hits: [{ atMs: 100, strength: 1 }] } },
    }).rhythm);
    expect(closed).toContain('ЛУП ЗАМКНУТ');
  });
});
