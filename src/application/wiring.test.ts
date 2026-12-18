import { describe, expect, it } from 'vitest';

import { createRegistry } from '~/application/registry';
import { createSession } from '~/application/session';
import type { Session } from '~/application/session';
import { createScaleHolder } from '~/application/scaleSnap';
import { noteName } from '~/domain/audio/noteMath';
import { createDefaultParamBank } from '~/domain/params/bank';
import type { ActionId, ParamId, SoundPort } from '~/domain/params/types';
import type { AxisEvent } from '~/domain/bus/types';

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

// Окно высоты (span 52…69) + ИНВЕРСИЯ: рука НИЖЕ — нота ВЫШЕ.
// axisFor даёт значение оси, при котором прозвучит именно эта нота.
const PITCH_SPAN_MIN = 52;
const PITCH_SPAN_MAX = 69;
const axisFor = (midi: number): number =>
  1 - (midi - PITCH_SPAN_MIN) / (PITCH_SPAN_MAX - PITCH_SPAN_MIN);

const axisEvent = (channel: string, value: number, confidence = 1): AxisEvent => ({
  kind: 'axis',
  source: 'camera',
  channel,
  value,
  tsMs: 1000,
  confidence,
});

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

describe('виолончель: от руки до параметра', () => {
  it('высота левой руки даёт голос той же высоты', () => {
    const { session, calls } = createSpySession();

    session.handleEvent(axisEvent('left.height', axisFor(69)));

    const pitch = calls.find((call) => call.id === 'voice.pitch');
    expect(pitch?.value).toBeCloseTo(69, 6);
  });

  it('граница окна не «едет» из-за мёртвой зоны (инверсия)', () => {
    const { session, calls } = createSpySession();

    // Рука внизу (ось 0) — НОТА ВЕРХНЯЯ окна: инверсия грифа.
    session.handleEvent(axisEvent('left.height', 0));

    const pitch = calls.find((call) => call.id === 'voice.pitch');
    expect(pitch?.value).toBeCloseTo(PITCH_SPAN_MAX, 6);
  });

  it('сжатие кулака ведёт громкость: ладонь — тишина, кулак — громко', () => {
    const { session, calls } = createSpySession();

    // Почти кулак: громко и ярко (давление смычка). Кривая силы —
    // экспонента после инверсии: 0.8 → 0.64 → ~0.63 с мёртвой зоной.
    session.handleEvent(axisEvent('right.openness', 0.2));
    const levelCalls = (): number | undefined =>
      calls.filter((call) => call.id === 'voice.level').at(-1)?.value;
    const loud = levelCalls() ?? 0;
    expect(loud).toBeGreaterThan(0.5);
    expect(calls.find((call) => call.id === 'tone.cutoff')?.value).toBeGreaterThan(120);

    // Середина — мягкий фейд: экспонента тише линейной (0.25 → ~0.23).
    session.handleEvent(axisEvent('right.openness', 0.5));
    const mid = levelCalls() ?? 0;
    expect(mid).toBeGreaterThan(0.2);
    expect(mid).toBeLessThan(loud);
    // Тихий ход действительно плавный: середина шкалы — четверть громкости.
    expect(mid).toBeLessThan(0.4);

    // Раскрытая ладонь — тишина.
    session.handleEvent(axisEvent('right.openness', 1));
    expect(levelCalls()).toBe(0);
    // Шумового слоя у сжатия нет: пользователь просил чистый голос.
    expect(calls.every((call) => call.id !== 'voice.noise')).toBe(true);
  });

  it('скорость правой руки добавляется к громкости сжатия', () => {
    const { session, calls } = createSpySession();

    // Сжатие даёт базу (0.5 → ~0.23), движение подливает сверху.
    session.handleEvent(axisEvent('right.openness', 0.5));
    const squeezeOnly = calls.filter((call) => call.id === 'voice.level').at(-1)?.value ?? 0;

    session.handleEvent(axisEvent('right.bowSpeed', 0.8));
    const withMotion = calls.filter((call) => call.id === 'voice.level').at(-1)?.value ?? 0;

    // «Сложить» (INPUT-BUS §8.2): 0.23 + 0.48 ≈ 0.71, а не «победил один».
    expect(withMotion).toBeGreaterThan(squeezeOnly);
    expect(withMotion).toBeGreaterThan(0.5);
  });

  it('вибрация левой руки задаёт глубину и частоту вибрато', () => {
    const { session, calls } = createSpySession();

    session.handleEvent(axisEvent('left.vibratoDepth', 0.3));
    session.handleEvent(axisEvent('left.vibratoRate', 5.5));

    expect(calls.find((call) => call.id === 'voice.vibratoDepth')?.value).toBeGreaterThan(0);
    expect(calls.find((call) => call.id === 'voice.vibratoRate')?.value).toBeCloseTo(5.5, 6);
  });

  it('вибрато — только от левой руки: правая занята громкостью', () => {
    const { session, calls } = createSpySession();

    session.handleEvent(axisEvent('left.vibratoDepth', 0.5));
    session.handleEvent(axisEvent('right.vibratoDepth', 0.9));

    // Левая даёт 0.35 (0.5 × 0.7 — тонко); дрожь правой игнорируется:
    // её тряска путалась под игру громкости (просьба игрока).
    const depth = calls.filter((call) => call.id === 'voice.vibratoDepth').at(-1)?.value ?? 0;
    expect(depth).toBeCloseTo(0.35, 2);
  });

  it('изгиб прижатого пальца даёт бенд поверх прилипшей ноты', () => {
    const { session, calls } = createSpySession(createScaleHolder({ kind: 'pentatonic', tonic: 0 }));

    session.handleEvent(axisEvent('left.height', axisFor(66.4)));
    expect(calls.filter((call) => call.id === 'voice.pitch').at(-1)?.value).toBe(67);

    // Изгиб на пол-шкалы = +1 полутон: бенд живёт ПОСЛЕ прилипания, лад
    // его не съедает. Вибрато поверх — «двойное бенд».
    session.handleEvent(axisEvent('left.bend', 0.5));
    expect(calls.filter((call) => call.id === 'voice.pitch').at(-1)?.value).toBe(68);

    // Палец вернулся — нота вернулась в гриф.
    session.handleEvent(axisEvent('left.bend', 0));
    expect(calls.filter((call) => call.id === 'voice.pitch').at(-1)?.value).toBe(67);
  });
});

describe('виолончель: всегда в лад', () => {
  it('пентатоника: высота прилипает к ближайшей ступени', () => {
    const { session, calls } = createSpySession(createScaleHolder({ kind: 'pentatonic', tonic: 0 }));

    session.handleEvent(axisEvent('left.height', axisFor(66.4)));

    expect(calls.find((call) => call.id === 'voice.pitch')?.value).toBe(67);
  });

  it('хроматика: прилипание к ближайшему полутону', () => {
    const { session, calls } = createSpySession(createScaleHolder({ kind: 'chromatic', tonic: 0 }));

    session.handleEvent(axisEvent('left.height', axisFor(66.4)));

    expect(calls.find((call) => call.id === 'voice.pitch')?.value).toBe(66);
  });

  it('свободно: микро-высота проходит как есть', () => {
    const { session, calls } = createSpySession(createScaleHolder({ kind: 'free', tonic: 0 }));

    session.handleEvent(axisEvent('left.height', axisFor(66.4)));

    expect(calls.find((call) => call.id === 'voice.pitch')?.value).toBeCloseTo(66.4, 6);
  });
});

describe('виолончель: индикатор ноты', () => {
  it('индикатор показывает применённую высоту', () => {
    const { session } = createSpySession(createScaleHolder({ kind: 'pentatonic', tonic: 0 }));

    session.handleEvent(axisEvent('left.height', axisFor(66.4)));

    expect(session.state().note?.midi).toBe(67);
    expect(session.state().note?.name).toBe(noteName(67));
  });

  it('потеря руки убирает ноту', () => {
    const { session } = createSpySession();

    session.handleEvent(axisEvent('left.height', 0.5));
    expect(session.state().note).not.toBeNull();

    session.handleEvent(axisEvent('left.height', 0, 0));
    expect(session.state().note).toBeNull();
  });
});
