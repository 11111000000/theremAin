import { describe, expect, it } from 'vitest';

import { createRegistry } from '~/application/registry';
import type { Registry } from '~/application/registry';
import { createSession } from '~/application/session';
import type { Session } from '~/application/session';
import { noteName } from '~/domain/audio/noteMath';
import { VOICE_PITCH_MAX_MIDI, VOICE_PITCH_MIN_MIDI, createDefaultParamBank } from '~/domain/params/bank';
import type { ActionId, ParamId, SoundPort } from '~/domain/params/types';
import type { AxisEvent, TriggerEvent } from '~/domain/bus/types';

/**
 * Интеграция M1: ось микрофона → привязка → значение параметра → звук.
 *
 * Тест без DOM и без Web Audio: подменён только порт звука (приложение
 * общается со звуком через него — ровно так, как в жизни). Всё остальное —
 * настоящий реестр, настоящая сессия, настоящий движок привязок.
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

/**
 * Значение оси высоты для заданной MIDI-ноты.
 *
 * Ось микрофона нормирована по диапазону детекции, и параметр голоса взял
 * тот же диапазон. Если бы диапазоны разошлись, здесь появился бы сдвиг —
 * ровно тот дефект, который ловит этот тест.
 */
const axisFor = (midi: number): number =>
  (midi - VOICE_PITCH_MIN_MIDI) / (VOICE_PITCH_MAX_MIDI - VOICE_PITCH_MIN_MIDI);

const axisEvent = (channel: string, value: number): AxisEvent => ({
  kind: 'axis',
  source: 'mic',
  channel,
  value,
  tsMs: 1000,
  confidence: 1,
});

/** Сессия с подменённым портом. */
const createSpySession = (): {
  readonly session: Session;
  readonly registry: Registry;
  readonly calls: { id: ParamId; value: number }[];
  readonly triggers: { readonly action: ActionId; readonly strength: number; readonly atMs: number | undefined }[];
} => {
  const spy = createSpyPort();
  const registry = createRegistry();
  const session = createSession({
    registry,
    port: spy.port,
    params: createDefaultParamBank(),
    // Планировщик лупа — заглушка: этот тест про маршрут события, а не про
    // таймеры.
    createLoopScheduler: () => ({ start: () => undefined, stop: () => undefined }),
  });
  return { session, registry, calls: spy.calls, triggers: spy.triggers };
};

describe('M1: от свиста до параметра', () => {
  it('свист ля первой октавы (A4) даёт голос той же высоты', () => {
    const { session, calls } = createSpySession();

    session.handleEvent(axisEvent('mic.pitchFast', axisFor(69)));

    const pitch = calls.find((call) => call.id === 'voice.pitch');
    expect(pitch).toBeDefined();
    expect(pitch?.value).toBeCloseTo(69, 6);
  });

  it('свист ля малой октавы (A3) даёт голос той же высоты', () => {
    // A3 в русской нотации — MIDI 57; в международной это «ля малой октавы»,
    // а «ля первой октавы» — MIDI 69. Проверка на обоих ловит ошибку в
    // масштабе шкалы сдвигом на октаву.
    const { session, calls } = createSpySession();

    session.handleEvent(axisEvent('mic.pitchFast', axisFor(57)));

    const pitch = calls.find((call) => call.id === 'voice.pitch');
    expect(pitch).toBeDefined();
    expect(pitch?.value).toBeCloseTo(57, 6);
  });

  it('высота не «поехала» на полутон из-за мёртвой зоны привязки', () => {
    const { session, calls } = createSpySession();

    // Нижняя граница диапазона: мёртвая зона в 5% шкалы обрезала бы её в ноль.
    session.handleEvent(axisEvent('mic.pitchFast', axisFor(VOICE_PITCH_MIN_MIDI)));

    const pitch = calls.find((call) => call.id === 'voice.pitch');
    expect(pitch?.value).toBeCloseTo(VOICE_PITCH_MIN_MIDI, 6);
  });

  it('громкость микрофона ведёт громкость голоса', () => {
    const { session, calls } = createSpySession();

    session.handleEvent(axisEvent('mic.level', 0.8));

    const level = calls.find((call) => call.id === 'voice.level');
    expect(level).toBeDefined();
    expect(level?.value).toBeGreaterThan(0);
    expect(level?.value).toBeLessThanOrEqual(1);
  });

  it('каждая ось ведёт свой параметр, а не чужой', () => {
    const { session, calls } = createSpySession();

    session.handleEvent(axisEvent('mic.vibrato', 0.5));
    session.handleEvent(axisEvent('mic.vibratoRate', 0.5));

    const ids = calls.map((call) => call.id);
    expect(ids).toContain('voice.vibratoDepth');
    expect(ids).toContain('voice.vibratoRate');
    expect(ids).not.toContain('voice.pitch');
  });
});

describe('M1: индикатор ноты', () => {
  it('индикатор показывает текущую высоту по оси mic.pitch', () => {
    const { session, registry } = createSpySession();
    const scale = registry.axisScale('mic.pitch');
    expect(scale?.kind).toBe('midi');
    const expected = (scale?.min ?? 0) + 0.5 * ((scale?.max ?? 0) - (scale?.min ?? 0));

    session.handleEvent(axisEvent('mic.pitch', 0.5));

    expect(session.state().note?.name).toBe(noteName(expected));
  });

  it('потеря высоты убирает ноту из индикатора', () => {
    const { session } = createSpySession();

    session.handleEvent(axisEvent('mic.pitch', 0.5));
    expect(session.state().note).not.toBeNull();

    session.handleEvent({ ...axisEvent('mic.pitch', 0), confidence: 0 });
    expect(session.state().note).toBeNull();
  });

  it('закрытая нота сохраняется в журнале нот', () => {
    const { session } = createSpySession();

    session.handleEvent({
      kind: 'note',
      source: 'mic',
      channel: 'mic.note',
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
    // Индикатор показывает текущую высоту, а не последнюю закрытую ноту.
    expect(session.state().note).toBeNull();
  });

  it('удар микрофона бьёт в перкуссию и ложится в луп', () => {
    const { session, calls, triggers } = createSpySession();

    const hit: TriggerEvent = {
      kind: 'trigger',
      source: 'mic',
      channel: 'mic.hit',
      tsMs: 300,
      strength: 0.9,
    };
    session.handleEvent(hit);

    expect(triggers).toEqual([{ action: 'percussion.hit', strength: 0.9, atMs: 0 }]);

    // Параметры удара не трогает: удар — действие, а не «громкость».
    expect(calls.filter((call) => call.id.startsWith('voice.'))).toEqual([]);
    const rhythm = session.state().rhythm;
    expect(rhythm.pattern.hits).toHaveLength(1);
    expect(rhythm.lastHit?.verdict).toBe('late');
  });

  it('термен: высота правой руки ведёт голос, левая — громкость', () => {
    const { session, calls } = createSpySession();

    session.handleEvent({
      ...axisEvent('right.height', 0.5),
      source: 'camera',
    });
    session.handleEvent({
      ...axisEvent('left.depth', 0.7),
      source: 'camera',
    });

    const pitch = calls.find((call) => call.id === 'voice.pitch');
    // 0.5 шкалы руки — середина диапазона голоса (MIDI).
    expect(pitch?.value).toBeGreaterThan(50);
    expect(pitch?.value).toBeLessThan(99);

    const level = calls.find((call) => call.id === 'voice.level');
    // Гейт открыт: близость 0.7 выше порога, уровень звучит.
    expect(level?.value).toBeGreaterThan(0.6);
  });
});
