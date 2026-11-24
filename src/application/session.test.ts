import { afterEach, describe, expect, it, vi } from 'vitest';

import { createRegistry } from '~/application/registry';
import type { Registry } from '~/application/registry';
import { createSession } from '~/application/session';
import type { Binding } from '~/domain/binding/types';
import { defaultTransform } from '~/domain/binding/types';
import type {
  AdapterContext,
  Capability,
  InputAdapter,
  InputEvent,
} from '~/domain/bus/types';
import { createDefaultParamBank } from '~/domain/params/bank';
import type { ParamId, SoundPort } from '~/domain/params/types';

/** Трансформация без мёртвой зоны: значение оси равно значению параметра. */
const identityTransform = { ...defaultTransform, deadzone: 0 };

/** Порядок вызовов `applyParam`: [id, value]. */
type AppliedCall = readonly [ParamId, number];

const makePort = (): { readonly port: SoundPort; readonly calls: AppliedCall[] } => {
  const calls: AppliedCall[] = [];
  const port: SoundPort = {
    nowMs: () => 1234,
    applyParam: (id, value) => {
      calls.push([id, value]);
    },
  };
  return { port, calls };
};

/** Источник-заглушка: запоминает контекст и умеет попросить разрешение. */
const makeAdapter = (
  options: {
    readonly id?: string;
    readonly capabilities?: readonly Capability[];
    readonly onStart?: (ctx: AdapterContext) => void | Promise<void>;
  } = {},
): InputAdapter & { readonly starts: number; readonly stops: number } => {
  let starts = 0;
  let stops = 0;
  return {
    id: options.id ?? 'test',
    title: 'Источник',
    capabilities: options.capabilities ?? [],
    get starts() {
      return starts;
    },
    get stops() {
      return stops;
    },
    start: async (ctx) => {
      starts += 1;
      await options.onStart?.(ctx);
    },
    stop: () => {
      stops += 1;
    },
  };
};

/** Реестр-заглушка: свои каналы, свои привязки, свой диапазон оси. */
const makeRegistry = (
  adapters: readonly InputAdapter[],
  bindings: readonly Binding[],
  ranges: Readonly<Record<string, { readonly min: number; readonly max: number }>> = {},
): Registry => ({
  adapters,
  capabilities: adapters.flatMap((adapter) => adapter.capabilities),
  axisRange: (channel) => ranges[channel],
  bindings,
});

const binding = (
  channel: string,
  target: string,
  transform = identityTransform,
): Binding => ({
  id: `test.${channel}->${target}`,
  source: 'test',
  channel,
  target,
  transform,
  enabled: true,
  priority: 10,
});

const axisEvent = (
  channel: string,
  value: number,
  source = 'test',
): InputEvent => ({
  kind: 'axis',
  source,
  channel,
  value,
  tsMs: 100,
  confidence: 1,
});

const noteEvent = (midi: number, cents: number): InputEvent => ({
  kind: 'note',
  source: 'test',
  channel: 'test.note',
  tsMs: 200,
  midi,
  cents,
  startMs: 100,
  durationMs: 100,
  vibratoCents: 0,
});

const triggerEvent = (): InputEvent => ({
  kind: 'trigger',
  source: 'test',
  channel: 'test.hit',
  tsMs: 300,
  strength: 0.8,
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('сессия', () => {
  it('стартует источники и переходит в режим listening', async () => {
    const adapter = makeAdapter();
    const { port } = makePort();
    const session = createSession({
      registry: makeRegistry([adapter], []),
      port,
      params: createDefaultParamBank(),
    });

    expect(session.state().mode).toBe('idle');
    await session.start();
    expect(adapter.starts).toBe(1);
    expect(session.state().mode).toBe('listening');
  });

  it('останавливает источники и возвращает режим idle', async () => {
    const adapter = makeAdapter();
    const { port } = makePort();
    const session = createSession({
      registry: makeRegistry([adapter], []),
      port,
      params: createDefaultParamBank(),
    });

    await session.start();
    session.stop();
    expect(adapter.stops).toBe(1);
    expect(session.state().mode).toBe('idle');
  });

  it('даёт адаптеру время из звуковых часов, а не из Date.now', async () => {
    let seen = -1;
    const adapter = makeAdapter({
      onStart: (ctx) => {
        seen = ctx.nowMs();
      },
    });
    const { port } = makePort();
    const session = createSession({
      registry: makeRegistry([adapter], []),
      port,
      params: createDefaultParamBank(),
    });

    await session.start();
    expect(seen).toBe(1234);
  });

  it('просит разрешение на микрофон и сразу останавливает дорожки', async () => {
    const stop = vi.fn();
    const getUserMedia = vi.fn().mockResolvedValue({ getTracks: () => [{ stop }] });
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });

    let granted: boolean | null = null;
    const adapter = makeAdapter({
      onStart: async (ctx) => {
        granted = await ctx.requestPermission();
      },
    });
    const { port } = makePort();
    const session = createSession({
      registry: makeRegistry([adapter], []),
      port,
      params: createDefaultParamBank(),
    });

    await session.start();
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true });
    expect(granted).toBe(true);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('отказ в разрешении не роняет сессию: режим остаётся listening', async () => {
    vi.stubGlobal('navigator', {
      mediaDevices: { getUserMedia: vi.fn().mockRejectedValue(new Error('отказано')) },
    });

    let granted: boolean | null = null;
    const adapter = makeAdapter({
      onStart: async (ctx) => {
        granted = await ctx.requestPermission();
        if (!granted) ctx.log('Микрофон: доступ не выдан — источник выключен');
      },
    });
    const { port } = makePort();
    const session = createSession({
      registry: makeRegistry([adapter], []),
      port,
      params: createDefaultParamBank(),
    });

    await session.start();
    expect(granted).toBe(false);
    expect(session.state().mode).toBe('listening');
    expect(session.state().log).toContain('Микрофон: доступ не выдан — источник выключен');
  });

  it('сбой запуска источника не роняет сессию, а попадает в журнал', async () => {
    const adapter = makeAdapter({
      onStart: () => {
        throw new Error('захват не удался');
      },
    });
    const { port } = makePort();
    const session = createSession({
      registry: makeRegistry([adapter], []),
      port,
      params: createDefaultParamBank(),
    });

    await session.start();
    expect(session.state().mode).toBe('listening');
    expect(session.state().log.join('\n')).toContain('захват не удался');
  });

  it('без navigator разрешение не выдаётся, но сессия работает', async () => {
    vi.stubGlobal('navigator', undefined);

    let granted: boolean | null = null;
    const adapter = makeAdapter({
      onStart: async (ctx) => {
        granted = await ctx.requestPermission();
      },
    });
    const { port } = makePort();
    const session = createSession({
      registry: makeRegistry([adapter], []),
      port,
      params: createDefaultParamBank(),
    });

    await session.start();
    expect(granted).toBe(false);
    expect(session.state().mode).toBe('listening');
  });

  it('ось приводится к значению параметра в его диапазоне', () => {
    const adapter = makeAdapter();
    const { port, calls } = makePort();
    const params = createDefaultParamBank();
    const session = createSession({
      registry: makeRegistry(
        [adapter],
        [binding('test.axis', 'voice.level')],
        { 'test.axis': { min: 0, max: 1 } },
      ),
      port,
      params,
    });

    session.handleEvent(axisEvent('test.axis', 0.5));

    expect(calls).toEqual([['voice.level', 0.5]]);
    const spec = params.get('voice.level');
    const value = calls[0]?.[1] ?? Number.NaN;
    expect(value).toBeGreaterThanOrEqual(spec?.min ?? 0);
    expect(value).toBeLessThanOrEqual(spec?.max ?? 1);
    expect(session.state().params.get('voice.level')).toBe(0.5);
    expect(session.state().channels.get('test.axis')).toBe(0.5);
  });

  it('биполярная оса приводится по объявленному диапазону', () => {
    const adapter = makeAdapter();
    const { port, calls } = makePort();
    const session = createSession({
      registry: makeRegistry(
        [adapter],
        [binding('test.pan', 'voice.level')],
        { 'test.pan': { min: -1, max: 1 } },
      ),
      port,
      params: createDefaultParamBank(),
    });

    // Ноль биполярной оси — середина шкалы, а не низ.
    session.handleEvent(axisEvent('test.pan', 0));
    expect(calls).toEqual([['voice.level', 0.5]]);
  });

  it('реальный реестр ведёт уровень микрофона в громкость голоса', () => {
    const { port, calls } = makePort();
    const session = createSession({
      registry: createRegistry(),
      port,
      params: createDefaultParamBank(),
    });

    session.handleEvent(axisEvent('mic.level', 1, 'mic'));
    expect(calls).toEqual([['voice.level', 1]]);
    expect(session.state().channels.get('mic.level')).toBe(1);
  });

  it('нота обновляет состояние: имя считается по MIDI', () => {
    const adapter = makeAdapter();
    const { port } = makePort();
    const session = createSession({
      registry: makeRegistry([adapter], []),
      port,
      params: createDefaultParamBank(),
    });

    session.handleEvent(noteEvent(69, 12));
    expect(session.state().note).toEqual({ midi: 69, name: 'A4', cents: 12 });
  });

  it('триггер не ломает сессию и ничего не меняет', () => {
    const adapter = makeAdapter();
    const { port, calls } = makePort();
    const session = createSession({
      registry: makeRegistry([adapter], [binding('test.axis', 'voice.level')]),
      port,
      params: createDefaultParamBank(),
    });

    const before = session.state();
    session.handleEvent(triggerEvent());
    expect(session.state().note).toBeNull();
    expect(session.state().channels.size).toBe(0);
    expect(calls).toEqual([]);
    expect(session.state().mode).toBe(before.mode);
  });

  it('подписчик получает изменения состояния и отписывается по-настоящему', () => {
    const adapter = makeAdapter();
    const { port } = makePort();
    const session = createSession({
      registry: makeRegistry([adapter], []),
      port,
      params: createDefaultParamBank(),
    });

    const seen: number[] = [];
    const unsubscribe = session.subscribe((state) => {
      seen.push(state.channels.size);
    });

    session.handleEvent(axisEvent('test.axis', 0.2));
    session.handleEvent(axisEvent('test.other', 0.3));
    expect(seen).toEqual([1, 2]);

    unsubscribe();
    session.handleEvent(axisEvent('test.third', 0.4));
    expect(seen).toEqual([1, 2]);
  });

  it('журнал помнит не больше 50 сообщений', async () => {
    const adapter = makeAdapter({
      onStart: (ctx) => {
        for (let i = 0; i < 60; i += 1) ctx.log(`сообщение ${i}`);
      },
    });
    const { port } = makePort();
    const session = createSession({
      registry: makeRegistry([adapter], []),
      port,
      params: createDefaultParamBank(),
    });

    await session.start();
    const log = session.state().log;
    expect(log.length).toBe(50);
    expect(log[log.length - 1]).toBe('сообщение 59');
  });

  it('сообщения адаптера попадают в журнал сессии', async () => {
    const adapter = makeAdapter({
      onStart: (ctx) => {
        ctx.log('Микрофон: захват пошёл');
      },
    });
    const { port } = makePort();
    const session = createSession({
      registry: makeRegistry([adapter], []),
      port,
      params: createDefaultParamBank(),
    });

    await session.start();
    expect(session.state().log).toContain('Микрофон: захват пошёл');
  });
});
