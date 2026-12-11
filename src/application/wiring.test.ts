import { describe, expect, it } from 'vitest';

import { createRegistry } from '~/application/registry';
import { createSession } from '~/application/session';
import type { Session } from '~/application/session';
import { createScaleHolder } from '~/application/scaleSnap';
import { noteName } from '~/domain/audio/noteMath';
import { VOICE_PITCH_MAX_MIDI, VOICE_PITCH_MIN_MIDI, createDefaultParamBank } from '~/domain/params/bank';
import type { ActionId, ParamId, SoundPort } from '~/domain/params/types';
import type { AxisEvent, TriggerEvent } from '~/domain/bus/types';

/**
 * Интеграция терм-вокса: рука → привязка → параметр голоса → звук.
 *
 * Тест без DOM и без Web Audio: подменён только порт звука. Реестр,
 * сессия и движок привязок — настоящие. Свистовых каналов в реестре
 * больше нет: высоту ведёт правая рука, громкость — левая.
 */

/** Порт звука, который только запоминает вызовы. */
const createSpyPort = (): {
  readonly port: SoundPort;
  readonly calls: { id: ParamId; value: number }[];
  readonly triggers: { readonly action: ActionId; readonly strength: number; readonly atMs: number | undefined }[];
} => {
  const calls: { id: ParamId; value: number }[] = [];
  const triggers: { action: ActionId; strength: number; atMs: number | undefined }[] = [];
  return {
    calls,
    triggers,
    port: {
      nowMs: () => 0,
      applyParam: (id, value) => {
        calls.push({ id, value });
      },
      playHarmony: () => undefined,
      releaseHarmony: () => undefined,
      releaseBass: () => undefined,
      trigger: (action, strength, atMs) => {
        triggers.push({ action, strength, atMs });
      },
      playNote: () => undefined,
    },
  };
};

/** Значение оси высоты для MIDI-ноты: шкала руки 0…1 — диапазон голоса. */
const axisFor = (midi: number): number =>
  (midi - VOICE_PITCH_MIN_MIDI) / (VOICE_PITCH_MAX_MIDI - VOICE_PITCH_MIN_MIDI);

const axisEvent = (channel: string, value: number, confidence = 1): AxisEvent => ({
  kind: 'axis',
  source: 'camera',
  channel,
  value,
  tsMs: 1000,
  confidence,
});

/** Сессия с подменённым портом; лад — по тесту. */
const createSpySession = (scale?: { get: () => { kind: 'free' | 'chromatic' | 'pentatonic' | 'major' | 'minor'; tonic: number } }): {
  readonly session: Session;
  readonly calls: { id: ParamId; value: number }[];
  readonly triggers: { readonly action: ActionId; readonly strength: number; readonly atMs: number | undefined }[];
} => {
  const spy = createSpyPort();
  const session = createSession({
    registry: createRegistry(),
    port: spy.port,
    params: createDefaultParamBank(),
    ...(scale === undefined ? {} : { scale }),
    createLoopScheduler: () => ({ start: () => undefined, stop: () => undefined }),
  });
  return { session, calls: spy.calls, triggers: spy.triggers };
};

describe('терм-вокс: от руки до параметра', () => {
  it('высота правой руки ляж первой октавы даёт голос той же высоты', () => {
    const { session, calls } = createSpySession();

    session.handleEvent(axisEvent('right.height', axisFor(69)));

    const pitch = calls.find((call) => call.id === 'voice.pitch');
    expect(pitch).toBeDefined();
    expect(pitch?.value).toBeCloseTo(69, 6);
  });

  it('нижняя граница шкалы не «едет» из-за мёртвой зоны', () => {
    const { session, calls } = createSpySession();

    session.handleEvent(axisEvent('right.height', 0));

    const pitch = calls.find((call) => call.id === 'voice.pitch');
    expect(pitch?.value).toBeCloseTo(VOICE_PITCH_MIN_MIDI, 6);
  });

  it('близость левой руки ведёт громкость голоса', () => {
    const { session, calls } = createSpySession();

    session.handleEvent(axisEvent('left.depth', 0.8));

    const level = calls.find((call) => call.id === 'voice.level');
    expect(level).toBeDefined();
    expect(level?.value).toBeGreaterThan(0);
    expect(level?.value).toBeLessThanOrEqual(1);
  });

  it('каждая ось ведёт свой параметр, а не чужой', () => {
    const { session, calls } = createSpySession();

    session.handleEvent(axisEvent('left.openness', 0.5));
    session.handleEvent(axisEvent('left.depth', 0.5));

    const ids = calls.map((call) => call.id);
    expect(ids).toContain('tone.cutoff');
    expect(ids).toContain('voice.level');
    expect(ids).not.toContain('voice.pitch');
  });
});

describe('терм-вокс: всегда в лад', () => {
  it('пентатоника: высота прилипает к ближайшей ступени', () => {
    const { session, calls } = createSpySession(createScaleHolder({ kind: 'pentatonic', tonic: 0 }));

    // Нота между ступенями: 66.4 (ля-диез чуть ниже) → ближайшая ступень
    // пентатоники от до — 67 (G4).
    session.handleEvent(axisEvent('right.height', axisFor(66.4)));

    const pitch = calls.find((call) => call.id === 'voice.pitch');
    expect(pitch?.value).toBe(67);
  });

  it('хроматика: прилипание к ближайшему полутону, микро-высоты нет', () => {
    const { session, calls } = createSpySession(createScaleHolder({ kind: 'chromatic', tonic: 0 }));

    session.handleEvent(axisEvent('right.height', axisFor(66.4)));

    const pitch = calls.find((call) => call.id === 'voice.pitch');
    expect(pitch?.value).toBe(66);
  });

  it('свободно: высота проходит как есть', () => {
    const { session, calls } = createSpySession(createScaleHolder({ kind: 'free', tonic: 0 }));

    session.handleEvent(axisEvent('right.height', axisFor(66.4)));

    const pitch = calls.find((call) => call.id === 'voice.pitch');
    expect(pitch?.value).toBeCloseTo(66.4, 6);
  });
});

describe('терм-вокс: индикатор ноты', () => {
  it('индикатор показывает применённую (прилипшую) высоту', () => {
    const { session } = createSpySession(createScaleHolder({ kind: 'pentatonic', tonic: 0 }));

    session.handleEvent(axisEvent('right.height', axisFor(66.4)));

    expect(session.state().note?.midi).toBe(67);
    expect(session.state().note?.name).toBe(noteName(67));
  });

  it('потеря руки (уверенность 0) убирает ноту', () => {
    const { session } = createSpySession();

    session.handleEvent(axisEvent('right.height', 0.5));
    expect(session.state().note).not.toBeNull();

    session.handleEvent(axisEvent('right.height', 0, 0));
    expect(session.state().note).toBeNull();
  });

  it('закрытая нота сохраняется в журнале нот', () => {
    const { session } = createSpySession();

    session.handleEvent({
      kind: 'note',
      source: 'camera',
      channel: 'camera.note',
      tsMs: 2000,
      midi: 69,
      cents: 4,
      startMs: 1000,
      durationMs: 1000,
      vibratoCents: 12,
    });

    const closed = session.state().notes;
    expect(closed).toHaveLength(1);
    expect(closed[0]?.name).toBe('A4');
    expect(closed[0]?.cents).toBe(4);
    expect(closed[0]?.durationMs).toBe(1000);
    expect(closed[0]?.vibratoCents).toBe(12);
  });
});

describe('терм-вокс: щипок — ритм', () => {
  it('щипок правой руки бьёт в перкуссию и ложится в луп', () => {
    const { session, calls, triggers } = createSpySession();

    const pinch: TriggerEvent = {
      kind: 'trigger',
      source: 'camera',
      channel: 'right.pinch',
      tsMs: 300,
      strength: 0.9,
    };
    session.handleEvent(pinch);

    expect(triggers).toEqual([{ action: 'percussion.hit', strength: 0.9, atMs: 0 }]);
    // Параметры удара не трогает: удар — действие, а не «громкость».
    expect(calls.filter((call) => call.id.startsWith('voice.'))).toEqual([]);
    const rhythm = session.state().rhythm;
    expect(rhythm.pattern.hits).toHaveLength(1);
    expect(rhythm.lastHit?.verdict).toBe('late');
  });
});
