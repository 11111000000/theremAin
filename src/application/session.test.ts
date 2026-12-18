import { afterEach, describe, expect, it, vi } from 'vitest';

import { createRegistry } from '~/application/registry';
import type { Registry } from '~/application/registry';
import { createSession } from '~/application/session';
import type { LoopSchedulerFactory, SessionScheduler } from '~/application/session';
import { noteName } from '~/domain/audio/noteMath';
import type { ActionBinding, Binding } from '~/domain/binding/types';
import { defaultTransform } from '~/domain/binding/types';
import type {
  AdapterContext,
  Capability,
  ChannelScale,
  InputAdapter,
  InputEvent,
  SelfSound,
} from '~/domain/bus/types';
import { createDefaultParamBank } from '~/domain/params/bank';
import type { ParamId, SoundPort } from '~/domain/params/types';

/** Трансформация без мёртвой зоны: значение оси равно значению параметра. */
const identityTransform = { ...defaultTransform, deadzone: 0 };

/** Порядок вызовов `applyParam`: [id, value]. */
type AppliedCall = readonly [ParamId, number];

/** Порядок вызовов `trigger`: [action, strength, at]. */
type TriggerCall = readonly [string, number, number | undefined];

/** Порядок вызовов `playNote`: [midi, durationMs, at]. */
type NoteCall = readonly [number, number, number | undefined];

const makePort = (): {
  readonly port: SoundPort;
  readonly calls: AppliedCall[];
  readonly triggers: TriggerCall[];
  readonly notes: NoteCall[];
} => {
  const calls: AppliedCall[] = [];
  const triggers: TriggerCall[] = [];
  const notes: NoteCall[] = [];
  const port: SoundPort = {
    nowMs: () => 1234,
    applyParam: (id, value) => {
      calls.push([id, value]);
    },
    playHarmony: () => undefined,
    releaseHarmony: () => undefined,
    releaseBass: () => undefined,
    trigger: (action, strength, atMs) => {
      triggers.push([action, strength, atMs]);
    },
    playNote: (midi, durationMs, atMs) => {
      notes.push([midi, durationMs, atMs]);
    },
  };
  return { port, calls, triggers, notes };
};

/**
 * Порт с управляемыми часами.
 *
 * Луп живёт по аудио-часам: чтобы проверить «человек хлопнул, замолчал,
 * цикл замкнулся», тесту нужно двигать время самому.
 */
const makeClockPort = (): {
  readonly port: SoundPort;
  readonly triggers: TriggerCall[];
  readonly notes: NoteCall[];
  readonly setClock: (value: number) => void;
} => {
  let clock = 1000;
  const triggers: TriggerCall[] = [];
  const notes: NoteCall[] = [];
  const port: SoundPort = {
    nowMs: () => clock,
    applyParam: () => undefined,
    playHarmony: () => undefined,
    releaseHarmony: () => undefined,
    releaseBass: () => undefined,
    trigger: (action, strength, atMs) => {
      triggers.push([action, strength, atMs]);
    },
    playNote: (midi, durationMs, atMs) => {
      notes.push([midi, durationMs, atMs]);
    },
  };
  return { port, triggers, notes, setClock: (value: number) => { clock = value; } };
};

/**
 * Планировщик вручную: задача копится, пока её не «выполнят».
 *
 * Тесты не должны зависеть от настоящих таймеров: склейка публикаций
 * проверяется по счётчику задач, а не по времени.
 */
const makeScheduler = (): {
  readonly scheduler: SessionScheduler;
  readonly flush: () => void;
  readonly pending: () => number;
} => {
  const tasks: (() => void)[] = [];
  return {
    scheduler: {
      schedule: (task) => {
        tasks.push(task);
      },
    },
    flush: () => {
      for (const task of tasks.splice(0, tasks.length)) task();
    },
    pending: () => tasks.length,
  };
};

/** Источник-заглушка: запоминает контекст и умеет попросить разрешение. */
const makeAdapter = (
  options: {
    readonly id?: string;
    readonly capabilities?: readonly Capability[];
    readonly onStart?: (ctx: AdapterContext) => void | Promise<void>;
    readonly markSelfSound?: (sound: SelfSound) => void;
    readonly clockNowMs?: () => number;
  } = {},
): InputAdapter & { readonly starts: number; readonly stops: number } => {
  let starts = 0;
  let stops = 0;
  return {
    id: options.id ?? 'test',
    title: 'Источник',
    capabilities: options.capabilities ?? [],
    ...(options.markSelfSound === undefined ? {} : { markSelfSound: options.markSelfSound }),
    ...(options.clockNowMs === undefined ? {} : { clockNowMs: options.clockNowMs }),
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

/** Реестр-заглушка: свои каналы, свои привязки, свой диапазон и шкала оси. */
const makeRegistry = (
  adapters: readonly InputAdapter[],
  bindings: readonly Binding[],
  ranges: Readonly<Record<string, { readonly min: number; readonly max: number }>> = {},
  scales: Readonly<Record<string, ChannelScale>> = {},
  actionBindings: readonly ActionBinding[] = [],
): Registry => ({
  adapters,
  capabilities: adapters.flatMap((adapter) => adapter.capabilities),
  axisRange: (channel) => ranges[channel],
  axisScale: (channel) => scales[channel],
  bindings,
  actionBindings,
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
  confidence = 1,
): InputEvent => ({
  kind: 'axis',
  source,
  channel,
  value,
  tsMs: 100,
  confidence,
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

/**
 * Шкала высоты для заглушки: ровная октава, чтобы ожидания читались
 * глазами (0 — C4, 0.5 — F#4, 1 — C5).
 */
const PITCH_SCALE: ChannelScale = { kind: 'midi', min: 60, max: 72 };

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

    session.setRecording(true); // лупер «вкл»: тесту нужна запись в луп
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

    session.setRecording(true); // лупер «вкл»: тесту нужна запись в луп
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

    session.setRecording(true); // лупер «вкл»: тесту нужна запись в луп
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

    session.setRecording(true); // лупер «вкл»: тесту нужна запись в луп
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

    session.setRecording(true); // лупер «вкл»: тесту нужна запись в луп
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

    session.setRecording(true); // лупер «вкл»: тесту нужна запись в луп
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

  it('октава сдвигает ноту целыми октавами поверх лада', () => {
    const { port, calls } = makePort();
    const session = createSession({
      registry: createRegistry(),
      port,
      params: createDefaultParamBank(),
    });

    session.handleEvent(axisEvent('right.height', 0.5, 'camera'));
    const base = calls.filter((call) => call[0] === 'voice.pitch').at(-1)?.[1] ?? 0;

    session.shiftOctave(1);
    session.handleEvent(axisEvent('right.height', 0.5, 'camera'));
    const up = calls.filter((call) => call[0] === 'voice.pitch').at(-1)?.[1] ?? 0;
    expect(up).toBeCloseTo(base + 12, 6);

    session.shiftOctave(-2);
    session.handleEvent(axisEvent('right.height', 0.5, 'camera'));
    const down = calls.filter((call) => call[0] === 'voice.pitch').at(-1)?.[1] ?? 0;
    expect(down).toBeCloseTo(base - 12, 6);
  });

  it('реальный реестр ведёт сжатие кулака в громкость голоса', () => {
    const { port, calls } = makePort();
    const session = createSession({
      registry: createRegistry(),
      port,
      params: createDefaultParamBank(),
    });

    // Кулак: раскрытость 0 после инверсии даёт полную громкость.
    session.handleEvent(axisEvent('right.openness', 0, 'camera'));
    expect(calls).toContainEqual(['voice.level', 1]);
    expect(session.state().channels.get('right.openness')).toBe(0);
  });

  it('два канала складываются в один параметр (режим «сложить»)', () => {
    const adapter = makeAdapter();
    const { port, calls } = makePort();
    const session = createSession({
      registry: makeRegistry(
        [adapter],
        [binding('test.squeeze', 'voice.level'), binding('test.motion', 'voice.level')],
      ),
      port,
      params: createDefaultParamBank(),
    });

    session.handleEvent(axisEvent('test.squeeze', 0.3));
    const squeezeOnly = calls.filter((call) => call[0] === 'voice.level').at(-1)?.[1] ?? 0;

    session.handleEvent(axisEvent('test.motion', 0.2));
    const combined = calls.filter((call) => call[0] === 'voice.level').at(-1)?.[1] ?? 0;

    // 0.3 + 0.2 = 0.5: вклады каналов суммируются, а не вытесняют друг
    // друга — так сжатие кулака и скорость смычка ведут громкость вместе.
    expect(squeezeOnly).toBeCloseTo(0.3, 6);
    expect(combined).toBeCloseTo(0.5, 6);
  });

  it('гейт голоса: тихий уровень закрывает ноту в ноль', () => {
    const adapter = makeAdapter();
    const { port, calls } = makePort();
    const session = createSession({
      registry: makeRegistry([adapter], [binding('test.axis', 'voice.level')]),
      port,
      params: createDefaultParamBank(),
    });

    // 0.05 ниже порога открытия: нота не начинается.
    session.handleEvent(axisEvent('test.axis', 0.05));
    expect(calls).toEqual([['voice.level', 0]]);

    // 0.5 открывает гейт: уровень звучит как есть.
    session.handleEvent(axisEvent('test.axis', 0.5));
    expect(calls[1]).toEqual(['voice.level', 0.5]);

    // 0.10 в зоне гистерезиса: гейт ещё открыт, уровень честный.
    session.handleEvent(axisEvent('test.axis', 0.1));
    expect(calls[2]).toEqual(['voice.level', 0.1]);

    // 0.03 ниже порога закрытия: нота закрыта.
    session.handleEvent(axisEvent('test.axis', 0.03));
    expect(calls[3]).toEqual(['voice.level', 0]);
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
    const { scheduler, flush } = makeScheduler();
    const session = createSession({
      registry: makeRegistry([adapter], []),
      port,
      params: createDefaultParamBank(),
      scheduler,
    });

    const seen: number[] = [];
    const unsubscribe = session.subscribe((state) => {
      seen.push(state.channels.size);
    });

    session.handleEvent(axisEvent('test.axis', 0.2));
    session.handleEvent(axisEvent('test.other', 0.3));
    // Частые события склеиваются в кадр: подписчик видит одно состояние.
    flush();
    expect(seen).toEqual([2]);

    unsubscribe();
    session.handleEvent(axisEvent('test.third', 0.4));
    flush();
    expect(seen).toEqual([2]);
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

    session.setRecording(true); // лупер «вкл»: тесту нужна запись в луп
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

    session.setRecording(true); // лупер «вкл»: тесту нужна запись в луп
    await session.start();
    expect(session.state().log).toContain('Микрофон: захват пошёл');
  });
});

describe('сессия: запуск источников', () => {
  /** Запуск, который можно отпустить вручную (первый запуск — только он). */
  const makePendingAdapter = (): {
    readonly adapter: InputAdapter & { readonly starts: number; readonly stops: number };
    readonly release: () => void;
  } => {
    let release: (() => void) | null = null;
    let first = true;
    const adapter = makeAdapter({
      onStart: () => {
        if (!first) return undefined;
        first = false;
        return new Promise<void>((resolve) => {
          release = resolve;
        });
      },
    });
    return { adapter, release: () => release?.() };
  };

  it('повторный старт во время запуска не запускает источник второй раз', async () => {
    const { adapter, release } = makePendingAdapter();
    const { port } = makePort();
    const session = createSession({
      registry: makeRegistry([adapter], []),
      port,
      params: createDefaultParamBank(),
    });

    const first = session.start();
    // Пока идёт запуск, режим — «starting», и второй вызов обязан быть
    // пустым номером: два захвата микрофона оставили бы один включённым.
    expect(session.state().mode).toBe('starting');
    await session.start();
    expect(adapter.starts).toBe(1);

    release();
    await first;
    expect(session.state().mode).toBe('listening');
    expect(adapter.starts).toBe(1);
  });

  it('остановка во время запуска не оставляет сессию в режиме listening', async () => {
    const { adapter, release } = makePendingAdapter();
    const { port } = makePort();
    const session = createSession({
      registry: makeRegistry([adapter], []),
      port,
      params: createDefaultParamBank(),
    });

    const started = session.start();
    expect(session.state().mode).toBe('starting');
    session.stop();
    expect(session.state().mode).toBe('idle');

    // Запуск доходит до конца уже после остановки: перехода в «слушает» быть
    // не должно — источник выключен.
    release();
    await started;
    expect(session.state().mode).toBe('idle');
    expect(adapter.stops).toBe(1);
  });

  it('после отменённого запуска можно запустить сессию заново', async () => {
    const { adapter, release } = makePendingAdapter();
    const { port } = makePort();
    const session = createSession({
      registry: makeRegistry([adapter], []),
      port,
      params: createDefaultParamBank(),
    });

    const started = session.start();
    session.stop();
    release();
    await started;

    await session.start();
    expect(session.state().mode).toBe('listening');
    expect(adapter.starts).toBe(2);
  });

  it('новый запуск ждёт незавершённый предыдущий: два входа в адаптер — это два микрофона', async () => {
    const { adapter, release } = makePendingAdapter();
    const { port } = makePort();
    const session = createSession({
      registry: makeRegistry([adapter], []),
      port,
      params: createDefaultParamBank(),
    });

    const first = session.start();
    session.stop();
    const second = session.start();

    // Второй запуск не входит в адаптер, пока первый не закончился.
    expect(adapter.starts).toBe(1);

    release();
    await Promise.all([first, second]);

    expect(adapter.starts).toBe(2);
    expect(session.state().mode).toBe('listening');
  });
});

describe('сессия: индикатор ноты', () => {
  const makeSession = (): ReturnType<typeof createSession> => {
    const adapter = makeAdapter();
    const { port } = makePort();
    return createSession({
      registry: makeRegistry([adapter], [], {}, { 'test.pitch': PITCH_SCALE }),
      port,
      params: createDefaultParamBank(),
    });
  };

  it('индикатор показывает текущую ноту по оси высоты', () => {
    const session = makeSession();

    // Половина шкалы 60…72 — это MIDI 66 (F#4).
    session.handleEvent(axisEvent('test.pitch', 0.5));

    const note = session.state().note;
    expect(note?.midi).toBeCloseTo(66, 9);
    expect(note?.name).toBe('F#4');
    expect(note?.cents).toBeCloseTo(0, 9);
  });

  it('индикатор показывает отклонение от ступени в центах', () => {
    const session = makeSession();

    // 0.51 шкалы — это MIDI 66.12: на 12 центов выше F#4.
    session.handleEvent(axisEvent('test.pitch', 0.51));

    const note = session.state().note;
    expect(note?.midi).toBeCloseTo(66.12, 9);
    expect(note?.cents).toBeCloseTo(12, 9);
  });

  it('уверенность 0 сбрасывает индикатор в прочерк', () => {
    const session = makeSession();

    session.handleEvent(axisEvent('test.pitch', 0.5));
    expect(session.state().note).not.toBeNull();

    session.handleEvent(axisEvent('test.pitch', 0.5, 'test', 0));
    expect(session.state().note).toBeNull();
  });

  it('после остановки нота сбрасывается в прочерк', () => {
    const session = makeSession();

    session.handleEvent(axisEvent('test.pitch', 0.5));
    expect(session.state().note).not.toBeNull();

    session.stop();
    expect(session.state().note).toBeNull();
  });

  it('канал без шкалы не превращается в ноту', () => {
    const session = makeSession();

    session.handleEvent(axisEvent('test.level', 0.5));

    expect(session.state().note).toBeNull();
  });

  it('событие с нулевой уверенностью не двигает параметры', () => {
    const adapter = makeAdapter();
    const { port, calls } = makePort();
    const session = createSession({
      registry: makeRegistry([adapter], [binding('test.axis', 'voice.level')]),
      port,
      params: createDefaultParamBank(),
    });

    session.handleEvent(axisEvent('test.axis', 0.9, 'test', 0));

    expect(calls).toEqual([]);
  });

  it('закрытая нота попадает в журнал нот, а не в индикатор', () => {
    const session = makeSession();

    session.handleEvent(noteEvent(69, 12));

    expect(session.state().note).toBeNull();
    const closed = session.state().notes;
    expect(closed).toHaveLength(1);
    expect(closed[0]?.name).toBe('A4');
    expect(closed[0]?.durationMs).toBe(100);
    expect(closed[0]?.vibratoCents).toBe(0);
  });
});

describe('сессия: частота публикаций', () => {
  it('десять событий оси дают одну публикацию за кадр', () => {
    const adapter = makeAdapter();
    const { port } = makePort();
    const { scheduler, flush } = makeScheduler();
    const session = createSession({
      registry: makeRegistry([adapter], []),
      port,
      params: createDefaultParamBank(),
      scheduler,
    });

    let published = 0;
    session.subscribe(() => {
      published += 1;
    });

    for (let i = 0; i < 10; i += 1) {
      session.handleEvent(axisEvent('test.axis', i / 10));
    }
    expect(published).toBe(0);

    flush();
    expect(published).toBe(1);
  });

  it('после кадра следующие события снова дают публикацию', () => {
    const adapter = makeAdapter();
    const { port } = makePort();
    const { scheduler, flush } = makeScheduler();
    const session = createSession({
      registry: makeRegistry([adapter], []),
      port,
      params: createDefaultParamBank(),
      scheduler,
    });

    let published = 0;
    session.subscribe(() => {
      published += 1;
    });

    session.handleEvent(axisEvent('test.axis', 0.1));
    flush();
    session.handleEvent(axisEvent('test.axis', 0.2));
    flush();

    expect(published).toBe(2);
  });

  it('редкие события (журнал, режим) публикуются сразу', () => {
    const adapter = makeAdapter({
      onStart: (ctx) => {
        ctx.log('Микрофон: захват пошёл');
      },
    });
    const { port } = makePort();
    const { scheduler } = makeScheduler();
    const session = createSession({
      registry: makeRegistry([adapter], []),
      port,
      params: createDefaultParamBank(),
      scheduler,
    });

    let published = 0;
    session.subscribe(() => {
      published += 1;
    });

    void session.start();

    // Журнал и смена режима — редкие события: ждать кадра нельзя, иначе
    // интерфейс отставал бы на полкадра.
    expect(published).toBeGreaterThan(0);
  });
});

describe('сессия: ось терменвокса по-настоящему', () => {
  it('индикатор показывает ноту из применённой высоты голоса', () => {
    const { port } = makePort();
    const registry = createRegistry();
    const session = createSession({
      registry,
      port,
      params: createDefaultParamBank(),
    });

    // Привязка высоты имеет окно span 52…69 (E3–A4) с ИНВЕРСИЕЙ: ось 0.5
    // → нормализованная 0.5 → середина окна 60.5.
    const expected = 60.5;

    session.handleEvent(axisEvent('right.height', 0.5, 'camera'));

    const note = session.state().note;
    expect(note?.midi).toBeCloseTo(expected, 9);
    expect(note?.name).toBe(noteName(expected));
  });

  it('потеря трекинга (уверенность 0) убирает ноту', () => {
    const { port } = makePort();
    const session = createSession({
      registry: createRegistry(),
      port,
      params: createDefaultParamBank(),
    });

    session.handleEvent(axisEvent('right.height', 0.5, 'camera'));
    session.handleEvent(axisEvent('right.height', 0, 'camera', 0));

    expect(session.state().note).toBeNull();
  });
});

describe('сессия: запись лупа и геометрия', () => {
  /** Привязка действия «удар заглушки → перкуссия». */
  const hitBinding = (enabled = true): ActionBinding => ({
    id: 'test.test.hit=>percussion.hit',
    source: 'test',
    channel: 'test.hit',
    action: 'percussion.hit',
    enabled,
    priority: 10,
  });

  /** Планировщик лупа вручную: окна выдаёт тест, а не таймер. */
  const makeLoopScheduler = (): LoopSchedulerFactory => (options) => ({
    start: () => options.onWindow(0, 0),
    stop: () => undefined,
  });

  it('запись выключается и удары перестают попадать в луп', () => {
    const adapter = makeAdapter();
    const { port } = makePort();
    const session = createSession({
      registry: makeRegistry([adapter], [], {}, {}, [hitBinding()]),
      port,
      params: createDefaultParamBank(),
      createLoopScheduler: makeLoopScheduler(),
    });

    session.setRecording(true); // лупер «вкл»: тесту нужна запись в луп
    session.handleEvent(triggerEvent());
    expect(session.state().rhythm.pattern.hits).toHaveLength(1);

    session.setRecording(false);
    expect(session.state().rhythm.recording).toBe(false);
    session.handleEvent({ ...triggerEvent(), tsMs: 500 });
    expect(session.state().rhythm.pattern.hits).toHaveLength(1);

    // Включили запись снова — удар снова попадает в луп (другая доля).
    session.setRecording(true);
    session.handleEvent({ ...triggerEvent(), tsMs: 700 });
    expect(session.state().rhythm.pattern.hits).toHaveLength(2);
  });

  it('событие точек попадает в состояние для отрисовки', () => {
    const adapter = makeAdapter();
    const { port } = makePort();
    const session = createSession({
      registry: makeRegistry([adapter], []),
      port,
      params: createDefaultParamBank(),
    });

    session.handleEvent({
      kind: 'points',
      source: 'camera',
      channel: 'hand.points',
      tsMs: 100,
      points: [{ x: 0.1, y: 0.2, z: 0 }],
    });

    expect(session.state().points.get('hand.points')).toHaveLength(1);
  });

  it('бегунок лупа живёт в пределах цикла', () => {
    const adapter = makeAdapter();
    const { port } = makePort();
    const session = createSession({
      registry: makeRegistry([adapter], []),
      port,
      params: createDefaultParamBank(),
    });

    const playhead = session.state().rhythm.playheadMs;
    expect(playhead).toBeGreaterThanOrEqual(0);
    // Порт отдаёт 1234 мс; период лупа — 32 шага по 125 мс = 4000 мс.
    expect(playhead).toBeLessThan(4000);
  });
});

describe('сессия: ритм', () => {
  /** Привязка действия «удар заглушки → перкуссия». */
  const hitBinding = (enabled = true): ActionBinding => ({
    id: 'test.test.hit=>percussion.hit',
    source: 'test',
    channel: 'test.hit',
    action: 'percussion.hit',
    enabled,
    priority: 10,
  });

  /**
   * Планировщик лупа вручную: окна выдаёт тест, а не таймер.
   *
   * Настоящие таймеры в юнит-тесте — это зависимость от реального времени:
   * окно проверяется вызовом, а не ожиданием.
   */
  const makeLoopScheduler = (): {
    readonly factory: LoopSchedulerFactory;
    readonly fire: (fromMs: number, toMs: number) => void;
    readonly starts: () => number;
    readonly stops: () => number;
  } => {
    let onWindow: (fromMs: number, toMs: number) => void = () => undefined;
    let starts = 0;
    let stops = 0;
    return {
      factory: (options) => {
        onWindow = options.onWindow;
        return {
          start: () => {
            starts += 1;
          },
          stop: () => {
            stops += 1;
          },
        };
      },
      fire: (fromMs, toMs) => {
        onWindow(fromMs, toMs);
      },
      starts: () => starts,
      stops: () => stops,
    };
  };

  it('лупер выключен при старте: удар звучит, но в луп не попадает', () => {
    const adapter = makeAdapter();
    const { port, triggers } = makePort();
    const loop = makeLoopScheduler();
    const session = createSession({
      registry: makeRegistry([adapter], [], {}, {}, [hitBinding()]),
      port,
      params: createDefaultParamBank(),
      createLoopScheduler: loop.factory,
    });

    session.handleEvent(triggerEvent());

    // Живой удар звучит всегда; в луп попадает только включённая запись
    // (лупер — два клика «вкл/стоп», по умолчанию он выключен).
    expect(triggers).toEqual([['percussion.hit', 0.8, 1234]]);
    expect(session.state().rhythm.recording).toBe(false);
    expect(session.state().rhythm.pattern.hits).toHaveLength(0);
  });

  it('удар звучит сразу и записывается в луп', () => {
    const adapter = makeAdapter();
    const { port, triggers } = makePort();
    const loop = makeLoopScheduler();
    const session = createSession({
      registry: makeRegistry([adapter], [], {}, {}, [hitBinding()]),
      port,
      params: createDefaultParamBank(),
      createLoopScheduler: loop.factory,
    });

    session.setRecording(true); // лупер «вкл»: тесту нужна запись в луп
    session.handleEvent(triggerEvent());

    // Живой удар — «фан-дубль»: звучит в момент события, а не в свой шаг.
    expect(triggers).toEqual([['percussion.hit', 0.8, 1234]]);
    // Удар записан по ВРЕМЕНИ: приложение повторит этот момент, а не
    // ровный шаг сетки.
    expect(session.state().rhythm.pattern.hits).toEqual([
      { atMs: 300, strength: 0.8 },
    ]);
    expect(session.state().rhythm.lastHit).toEqual({ verdict: 'late', deltaMs: 50, kind: null });
    expect(loop.starts()).toBe(1);
  });

  it('отчёт точности накапливается по ударам', () => {
    const adapter = makeAdapter();
    const { port } = makePort();
    const session = createSession({
      registry: makeRegistry([adapter], [], {}, {}, [hitBinding()]),
      port,
      params: createDefaultParamBank(),
      createLoopScheduler: makeLoopScheduler().factory,
    });

    session.setRecording(true); // лупер «вкл»: тесту нужна запись в луп
    session.handleEvent(triggerEvent());
    session.handleEvent({ ...triggerEvent(), tsMs: 262 });

    const rhythm = session.state().rhythm;
    // Второй удар лёг в тот же шаг: на доле один голос, а не два.
    expect(rhythm.pattern.hits).toHaveLength(1);
    expect(rhythm.report.total).toBe(2);
    expect(rhythm.report.hits).toBe(2);
    expect(rhythm.report.byVerdict.late).toBe(1);
    expect(rhythm.report.byVerdict.tight).toBe(1);
  });

  it('отключённая привязка действия не звучит и не пишет луп', () => {
    const adapter = makeAdapter();
    const { port, triggers } = makePort();
    const loop = makeLoopScheduler();
    const session = createSession({
      registry: makeRegistry([adapter], [], {}, {}, [hitBinding(false)]),
      port,
      params: createDefaultParamBank(),
      createLoopScheduler: loop.factory,
    });

    session.setRecording(true); // лупер «вкл»: тесту нужна запись в луп
    session.handleEvent(triggerEvent());

    expect(triggers).toEqual([]);
    expect(session.state().rhythm.pattern.hits).toEqual([]);
    expect(loop.starts()).toBe(0);
  });

  it('четыре хлопка — приложение повторяет их ритм, а не ровную сетку', async () => {
    const adapter = makeAdapter();
    const clockPort = makeClockPort();
    const loop = makeLoopScheduler();
    const session = createSession({
      registry: makeRegistry([adapter], [], {}, {}, [hitBinding()]),
      port: clockPort.port,
      params: createDefaultParamBank(),
      createLoopScheduler: loop.factory,
    });

    session.setRecording(true); // лупер «вкл»: тесту нужна запись в луп
    await session.start();
    // Человек хлопнул четыре раза через 400 мс.
    for (const atMs of [1000, 1400, 1800, 2200]) {
      clockPort.setClock(atMs);
      session.handleEvent({ ...triggerEvent(), tsMs: atMs });
    }
    clockPort.triggers.length = 0;

    // Человек замолчал: цикл замыкается на записанном отрезке.
    clockPort.setClock(2900);
    loop.fire(2900, 3020);

    // Длина цикла: 1200 мс фразы + фиксированный хвост 120 мс. Темп
    // приложения — не сетка: цикл ровно такой, как человек хлопал.
    const pattern = session.state().rhythm.pattern;
    expect(pattern.cycleStartMs).toBe(1000);
    expect(pattern.cycleMs).toBe(1320);

    // Первый удар фразы повторяется через 1320 мс после начала — ровно так,
    // как человек хлопал.
    loop.fire(2290, 2400);
    expect(clockPort.triggers).toEqual([['percussion.hit', 0.8, 2320]]);
  });

  it('свист записывается в мелодию и повторяется в ритме петли', async () => {
    const adapter = makeAdapter();
    const clockPort = makeClockPort();
    const loop = makeLoopScheduler();
    const session = createSession({
      registry: makeRegistry([adapter], [], {}, {}, [hitBinding()]),
      port: clockPort.port,
      params: createDefaultParamBank(),
      createLoopScheduler: loop.factory,
    });

    session.setRecording(true); // лупер «вкл»: тесту нужна запись в луп
    await session.start();
    // Человек хлопнул и на свисте напел: удары задают ритм, ноты — мелодию.
    for (const atMs of [1000, 1400]) {
      clockPort.setClock(atMs);
      session.handleEvent({ ...triggerEvent(), tsMs: atMs });
    }
    clockPort.setClock(1200);
    session.handleEvent({
      kind: 'note',
      source: 'mic',
      channel: 'mic.note',
      tsMs: 1200,
      midi: 69,
      cents: 0,
      startMs: 1200,
      durationMs: 400,
      vibratoCents: 0,
    });
    expect(session.state().rhythm.melodyNotes).toBe(1);
    clockPort.notes.length = 0;

    // Человек замолчал — цикл замкнулся.
    clockPort.setClock(2200);
    loop.fire(2200, 2320);
    clockPort.notes.length = 0;

    // Мелодия повторяется в цикле: нота была на 1200, цикл начался на 1000
    // и длится 520 мс (400 мс фразы + 120 мс хвоста — свободный темп, без
    // сетки). Фаза ноты 200 мс — она звучит на 1200, 1720, 2240… Бас-пульса
    // в воспроизведении больше нет: нужен чистый голос виолончели (M7),
    // низ держит дрон бас-драйвера.
    loop.fire(2150, 2260);
    expect(clockPort.notes.map((note) => [note[0], note[2]])).toEqual([[69, 2240]]);
  });

  it('замкнуть петлю вручную: записанное становится повторяемым', async () => {
    const adapter = makeAdapter();
    const clockPort = makeClockPort();
    const loop = makeLoopScheduler();
    const session = createSession({
      registry: makeRegistry([adapter], [], {}, {}, [hitBinding()]),
      port: clockPort.port,
      params: createDefaultParamBank(),
      createLoopScheduler: loop.factory,
    });

    session.setRecording(true); // лупер «вкл»: тесту нужна запись в луп
    await session.start();
    for (const atMs of [1000, 1400]) {
      clockPort.setClock(atMs);
      session.handleEvent({ ...triggerEvent(), tsMs: atMs });
    }
    // Цикл ещё открыт: человек не замолкал.
    expect(session.state().rhythm.pattern.cycleMs).toBe(0);

    session.closeLoopNow();

    const pattern = session.state().rhythm.pattern;
    expect(pattern.cycleStartMs).toBe(1000);
    expect(pattern.cycleMs).toBeGreaterThan(0);
  });

  it('петля выгружается в JSON: моменты ударов и нот', async () => {
    const adapter = makeAdapter();
    const clockPort = makeClockPort();
    const loop = makeLoopScheduler();
    const session = createSession({
      registry: makeRegistry([adapter], [], {}, {}, [hitBinding()]),
      port: clockPort.port,
      params: createDefaultParamBank(),
      createLoopScheduler: loop.factory,
    });

    session.setRecording(true); // лупер «вкл»: тесту нужна запись в луп
    await session.start();
    clockPort.setClock(1000);
    session.handleEvent({ ...triggerEvent(), tsMs: 1000 });
    clockPort.setClock(1200);
    session.handleEvent({
      kind: 'note',
      source: 'mic',
      channel: 'mic.note',
      tsMs: 1200,
      midi: 69,
      cents: 0,
      startMs: 1200,
      durationMs: 400,
      vibratoCents: 0,
    });

    const parsed = JSON.parse(session.loopJson()) as {
      cycleStartMs: number;
      cycleMs: number;
      hits: { atMs: number; strength: number }[];
      melody: { atMs: number; midi: number }[];
    };
    expect(parsed.hits).toEqual([{ atMs: 1000, strength: 0.8 }]);
    expect(parsed.melody).toEqual([{ atMs: 1200, midi: 69, durationMs: 400 }]);
    expect(typeof parsed.cycleStartMs).toBe('number');
  });

  it('штрих по струнам — аккорд: обе высоты звучат в петле', async () => {
    const adapter = makeAdapter();
    const clockPort = makeClockPort();
    const loop = makeLoopScheduler();
    const session = createSession({
      registry: makeRegistry([adapter], [], {}, {}, [hitBinding()]),
      port: clockPort.port,
      params: createDefaultParamBank(),
      createLoopScheduler: loop.factory,
    });

    session.setRecording(true); // лупер «вкл»: тесту нужна запись в луп
    await session.start();
    // Два штриха: Am (64, 69) на 1000 и E (64, 71) на 1500.
    const strums: readonly (readonly [number, number])[] = [[1000, 64], [1020, 69], [1500, 64], [1520, 71]];
    for (const [atMs, midi] of strums) {
      clockPort.setClock(atMs);
      session.handleEvent({
        kind: 'note',
        source: 'mic',
        channel: 'mic.note',
        tsMs: atMs,
        midi,
        cents: 0,
        startMs: atMs,
        durationMs: 400,
        vibratoCents: 0,
      });
    }

    // Два штриха — две записи с аккордами.
    expect(session.state().rhythm.melodyNotes).toBe(2);
    // И два удара ритма: штрих задаёт петлю так же, как хлопок.
    expect(session.state().rhythm.pattern.hits.length).toBe(2);

    // Человек замолчал — цикл замкнулся.
    clockPort.setClock(2400);
    loop.fire(2400, 2520);
    const cycleMs = session.state().rhythm.pattern.cycleMs;
    expect(cycleMs).toBeGreaterThan(0);

    // Повтор: на моменте первого штриха обе его высоты звучат вместе.
    clockPort.notes.length = 0;
    loop.fire(1000 + cycleMs, 1000 + cycleMs + 150);
    const atChordTime = clockPort.notes
      .filter((note) => note[2] === 1000 + cycleMs)
      .map((note) => note[0]);
    expect(atChordTime).toContain(64);
    expect(atChordTime).toContain(69);
  });

  it('цикл замкнулся — бас-пульса нет: низ держит дрон, играет только мелодия', async () => {
    const adapter = makeAdapter();
    const clockPort = makeClockPort();
    const loop = makeLoopScheduler();
    const session = createSession({
      registry: makeRegistry([adapter], [], {}, {}, [hitBinding()]),
      port: clockPort.port,
      params: createDefaultParamBank(),
      createLoopScheduler: loop.factory,
    });

    session.setRecording(true); // лупер «вкл»: тесту нужна запись в луп
    await session.start();
    for (const atMs of [1000, 1400]) {
      clockPort.setClock(atMs);
      session.handleEvent({ ...triggerEvent(), tsMs: atMs });
    }
    clockPort.setClock(1200);
    session.handleEvent({
      kind: 'note',
      source: 'mic',
      channel: 'mic.note',
      tsMs: 1200,
      midi: 69,
      cents: 0,
      startMs: 1200,
      durationMs: 400,
      vibratoCents: 0,
    });
    clockPort.notes.length = 0;

    clockPort.setClock(2100);
    loop.fire(1000, 3000);

    // Чистый голос виолончели: только записанная мелодия, без пульса.
    const played = clockPort.notes.map((note) => note[0]);
    expect(played.every((midi) => midi === 69)).toBe(true);
    expect(played.length).toBeGreaterThan(0);
  });

  it('без ударов бас молчит: линия не спорит с тишиной', async () => {
    const adapter = makeAdapter();
    const { port, notes } = makePort();
    const loop = makeLoopScheduler();
    const session = createSession({
      registry: makeRegistry([adapter], [], {}, {}, [hitBinding()]),
      port,
      params: createDefaultParamBank(),
      createLoopScheduler: loop.factory,
    });

    session.setRecording(true); // лупер «вкл»: тесту нужна запись в луп
    await session.start();
    // Удара не было — луп пуст, планировщик не запускался, но окно всё равно
    // спрашиваем: баса быть не должно.
    loop.fire(0, 3000);
    expect(notes).toHaveLength(0);
  });

  it('остановка сессии глушит планировщик лупа', async () => {
    const adapter = makeAdapter();
    const { port, triggers } = makePort();
    const loop = makeLoopScheduler();
    const session = createSession({
      registry: makeRegistry([adapter], [], {}, {}, [hitBinding()]),
      port,
      params: createDefaultParamBank(),
      createLoopScheduler: loop.factory,
    });

    session.setRecording(true); // лупер «вкл»: тесту нужна запись в луп
    await session.start();
    session.handleEvent(triggerEvent());
    session.stop();
    triggers.length = 0;

    loop.fire(4150, 4350);
    expect(triggers).toEqual([]);
    expect(loop.stops()).toBe(1);
  });

  it('настоящий реестр не превращает щипок в перкуссию', () => {
    const { port, triggers } = makePort();
    const session = createSession({
      registry: createRegistry(),
      port,
      params: createDefaultParamBank(),
      createLoopScheduler: makeLoopScheduler().factory,
    });

    session.handleEvent({
      kind: 'trigger',
      source: 'camera',
      channel: 'right.pinch',
      tsMs: 300,
      strength: 0.8,
    });

    expect(triggers).toEqual([]);
    expect(session.state().rhythm.pattern.hits).toHaveLength(0);
  });
});

describe('сессия: гонка запуска источника', () => {
  it('двойной startSource — один вход в адаптер', async () => {
    const { port } = makePort();
    // TS не видит присвоение из промиса: хранилище resolve вне сужения.
    let resolveStart: (() => void) | null = null;
    const slow = makeAdapter({
      id: 'slow',
      onStart: () => new Promise<void>((resolve) => {
        resolveStart = resolve as never;
      }),
    });
    const session = createSession({
      registry: makeRegistry([slow], []),
      port,
      params: createDefaultParamBank(),
    });

    const first = session.startSource('slow');
    const second = session.startSource('slow');
    (resolveStart as (() => void) | null)?.();
    await Promise.all([first, second]);

    expect(slow.starts).toBe(1);
    expect(session.state().sources.get('slow')).toBe(true);
  });

  it('неудачный запуск снимает бронь: кнопку можно нажать снова', async () => {
    const failing = makeAdapter({
      onStart: () => {
        throw new Error('denied');
      },
    });
    const { port } = makePort();
    const session = createSession({
      registry: makeRegistry([failing], []),
      port,
      params: createDefaultParamBank(),
    });

    await session.startSource('test');
    await session.startSource('test');

    expect(failing.starts).toBe(2);
    expect(session.state().sources.get('test')).toBe(false);
  });
});

describe('сессия: живая перепривязка', () => {
  /** Привязка действия «удар заглушки → перкуссия» (как в ритм-тестах). */
  const hitBinding = (enabled = true): ActionBinding => ({
    id: 'test.test.hit=>percussion.hit',
    source: 'test',
    channel: 'test.hit',
    action: 'percussion.hit',
    enabled,
    priority: 10,
  });

  /** Планировщик лупа вручную: окна выдаёт тест, а не таймер. */
  const makeLoopScheduler = (): LoopSchedulerFactory => {
    let onWindow: (fromMs: number, toMs: number) => void = () => undefined;
    return (options) => {
      onWindow = options.onWindow;
      return {
        start: () => onWindow(0, 0),
        stop: () => undefined,
      };
    };
  };

  it('setBindings меняет «что на что» без перезапуска', () => {
    const adapter = makeAdapter();
    const { port, calls } = makePort();
    const session = createSession({
      registry: makeRegistry([adapter], [binding('test.axis', 'voice.level')]),
      port,
      params: createDefaultParamBank(),
    });

    session.handleEvent(axisEvent('test.axis', 1));
    expect(calls).toEqual([['voice.level', 1]]);

    session.setBindings([binding('test.axis', 'voice.vibratoDepth')]);
    calls.length = 0;
    session.handleEvent(axisEvent('test.axis', 1));
    expect(calls).toEqual([['voice.vibratoDepth', 1]]);
  });

  it('setBindings заменяет и привязки действий', () => {
    const adapter = makeAdapter();
    const { port, triggers } = makePort();
    const session = createSession({
      registry: makeRegistry([adapter], [], {}, {}, [hitBinding()]),
      port,
      params: createDefaultParamBank(),
      createLoopScheduler: makeLoopScheduler(),
    });

    session.setRecording(true); // лупер «вкл»: тесту нужна запись в луп
    session.handleEvent(triggerEvent());
    expect(triggers).toHaveLength(1);

    session.setBindings([], []);
    triggers.length = 0;
    session.handleEvent(triggerEvent());
    expect(triggers).toEqual([]);
  });
});

describe('сессия: бас ведёт за голосом', () => {
  /** Привязка действия: удар заглушки → перкуссия (как в ритм-тестах). */
  const hitBinding = (): ActionBinding => ({
    id: 'test.test.hit=>percussion.hit',
    source: 'test',
    channel: 'test.hit',
    action: 'percussion.hit',
    enabled: true,
    priority: 10,
  });

  /**
   * Окна лупа вручную: сессия спрашивает у планировщика, что играть.
   */
  const makeLoopScheduler = (): {
    readonly factory: LoopSchedulerFactory;
    readonly fire: (fromMs: number, toMs: number) => void;
  } => {
    let onWindow: (fromMs: number, toMs: number) => void = () => undefined;
    return {
      factory: (options) => {
        onWindow = options.onWindow;
        return { start: () => undefined, stop: () => undefined };
      },
      fire: (fromMs, toMs) => {
        onWindow(fromMs, toMs);
      },
    };
  };

  it('пульс лупа не играется: чистый голос без метронома', async () => {
    const adapter = makeAdapter();
    const { port, notes } = makePort();
    const loop = makeLoopScheduler();
    const session = createSession({
      registry: makeRegistry([adapter], [], {}, {}, [hitBinding()]),
      port,
      params: createDefaultParamBank(),
      createLoopScheduler: loop.factory,
      bass: {
        update: () => undefined,
        release: () => undefined,
        rootMidi: () => 45,
        state: () => ({ rootMidi: 45, droneMidi: 45 }),
      },
    });

    session.setRecording(true); // лупер «вкл»: тесту нужна запись в луп
    await session.start();

    // Удар → в луп появляется запись, но пульса баса не звучит.
    session.handleEvent({
      kind: 'trigger', source: 'test', channel: 'test.hit', tsMs: 250, strength: 0.9,
    });
    loop.fire(0, 1000);

    const played = notes.map(([midi]) => midi);
    // Пентатоника от корня A2 больше не играет: пользователь просил чистый
    // голос виолончели. Корень остаётся в дроне (bassDriver).
    expect(played.every((midi) => midi !== 45 && midi !== 48 && midi !== 50 && midi !== 52 && midi !== 55)).toBe(true);
  });
});

describe('сессия: подыгрывание', () => {
  /** Планировщик лупа вручную: окна выдаёт тест, а не таймер. */
  const makeLoopScheduler = (): LoopSchedulerFactory => () => ({
    start: () => undefined,
    stop: () => undefined,
  });

  it('сессия кормит гармонию нотой и применённой громкостью', () => {
    const adapter = makeAdapter();
    const { port } = makePort();
    const seen: { midi: number | null; level: number }[] = [];
    // Привязка источника mic: громкость mic.level ведёт voice.level.
    const micLevelBinding: Binding = {
      id: 'mic.mic.level->voice.level',
      source: 'mic',
      channel: 'mic.level',
      target: 'voice.level',
      transform: identityTransform,
      enabled: true,
      priority: 10,
    };
    const session = createSession({
      registry: makeRegistry(
        [adapter],
        [micLevelBinding],
        {},
        { 'mic.pitch': { kind: 'midi', min: 60, max: 72 } },
      ),
      port,
      params: createDefaultParamBank(),
      createLoopScheduler: makeLoopScheduler(),
      harmony: {
        update: (note, applied) => {
          seen.push({ midi: note?.midi ?? null, level: applied.get('voice.level') ?? 0 });
        },
        release: () => undefined,
        state: () => ({ activeMidi: null, interval: null }),
      },
    });

    session.handleEvent({ kind: 'axis', source: 'mic', channel: 'mic.pitch', value: 0.5, tsMs: 100, confidence: 1 });
    session.handleEvent({ kind: 'axis', source: 'mic', channel: 'mic.level', value: 0.8, tsMs: 110, confidence: 1 });

    expect(seen.length).toBeGreaterThan(0);
    expect(seen.at(-1)?.midi).toBeCloseTo(66, 0);
    expect(seen.at(-1)?.level).toBeCloseTo(0.8, 2);
  });
});


describe('сессия: отметка своих звуков', () => {
  /** Привязка действия «удар заглушки → перкуссия». */
  const hitBinding = (): ActionBinding => ({
    id: 'test.test.hit=>percussion.hit',
    source: 'test',
    channel: 'test.hit',
    action: 'percussion.hit',
    enabled: true,
    priority: 10,
  });

  /** Планировщик лупа вручную: окна выдаёт тест, а не таймер. */
  const makeLoopScheduler = (): LoopSchedulerFactory => (options) => ({
    start: () => options.onWindow(0, 0),
    stop: () => undefined,
  });

  it('после удара приложения источник получает отметку «это наш звук»', () => {
    const marked: SelfSound[] = [];
    const adapter = makeAdapter({
      markSelfSound: (sound) => {
        marked.push(sound);
      },
      clockNowMs: () => 1234,
    });
    const { port } = makePort();
    const session = createSession({
      registry: makeRegistry([adapter], [], {}, {}, [hitBinding()]),
      port,
      params: createDefaultParamBank(),
      createLoopScheduler: makeLoopScheduler(),
    });

    session.setRecording(true); // лупер «вкл»: тесту нужна запись в луп
    session.handleEvent(triggerEvent());

    expect(marked).toHaveLength(1);
    expect(marked[0]?.broadband).toBe(true);
    // Часы источника совпадают с часами приложения — сдвига нет.
    expect(marked[0]?.atMs).toBeCloseTo(1234 + 12, 0);
  });

  it('звук из чужого контекста переводится в часы источника', () => {
    const marked: SelfSound[] = [];
    const adapter = makeAdapter({
      markSelfSound: (sound) => {
        marked.push(sound);
      },
      // Микрофонный контекст отстаёт на 900 мс: его нуль — позже.
      clockNowMs: () => 334,
    });
    const { port } = makePort();
    const session = createSession({
      registry: makeRegistry([adapter], [], {}, {}, [hitBinding()]),
      port,
      params: createDefaultParamBank(),
      createLoopScheduler: makeLoopScheduler(),
    });

    session.setRecording(true); // лупер «вкл»: тесту нужна запись в луп
    session.handleEvent(triggerEvent());

    // 1234 (приложение) − 334 (микрофон) = 900 мс разницы часов.
    expect(marked[0]?.atMs).toBeCloseTo(1234 + 12 - 900, 0);
  });

  it('источник без метода отметки — не мешает', () => {
    const adapter = makeAdapter();
    const { port } = makePort();
    const session = createSession({
      registry: makeRegistry([adapter], [], {}, {}, [hitBinding()]),
      port,
      params: createDefaultParamBank(),
      createLoopScheduler: makeLoopScheduler(),
    });

    expect(() => session.handleEvent(triggerEvent())).not.toThrow();
  });
});

describe('сессия: лупер «нажал — свистишь — отжал»', () => {
  const hitBinding = (enabled = true): ActionBinding => ({
    id: 'test.test.hit=>percussion.hit',
    source: 'test',
    channel: 'test.hit',
    action: 'percussion.hit',
    enabled,
    priority: 10,
  });

  const makeLoopScheduler = (): LoopSchedulerFactory => (options) => ({
    start: () => options.onWindow(0, 0),
    stop: () => undefined,
  });

  it('finishRecording закрывает цикл с хвостом, hit цикл замыкается', async () => {
    vi.useFakeTimers();
    try {
      const adapter = makeAdapter();
      const { port } = makePort();
      const session = createSession({
        registry: makeRegistry([adapter], [], {}, {}, [hitBinding()]),
        port,
        params: createDefaultParamBank(),
        createLoopScheduler: makeLoopScheduler(),
      });

      session.setRecording(true);
      session.handleEvent(triggerEvent()); // удар в 300 мс
      expect(session.state().rhythm.pattern.cycleMs).toBe(0); // цикл открыт

      session.finishRecording();
      // Хвост: запись ещё горит.
      expect(session.state().rhythm.recording).toBe(true);
      vi.advanceTimersByTime(500);
      expect(session.state().rhythm.recording).toBe(false);
      expect(session.state().rhythm.pattern.cycleMs).toBeGreaterThan(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('повторное нажатие во время хвоста отменяет закрытие', async () => {
    vi.useFakeTimers();
    try {
      const adapter = makeAdapter();
      const { port } = makePort();
      const session = createSession({
        registry: makeRegistry([adapter], [], {}, {}, [hitBinding()]),
        port,
        params: createDefaultParamBank(),
        createLoopScheduler: makeLoopScheduler(),
      });

      session.setRecording(true);
      session.finishRecording();
      session.setRecording(true); // человек начал новую попытку
      vi.advanceTimersByTime(500);

      expect(session.state().rhythm.recording).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('setCycleLength ×2 удлиняет цикл, ноты остаются', () => {
    const adapter = makeAdapter();
    const { port } = makePort();
    const session = createSession({
      registry: makeRegistry([adapter], [], {}, {}, [hitBinding()]),
      port,
      params: createDefaultParamBank(),
      createLoopScheduler: makeLoopScheduler(),
    });

    session.setRecording(true); // лупер «вкл»: тесту нужна запись в луп
    session.handleEvent(triggerEvent()); // удар в 300
    session.handleEvent({ ...triggerEvent(), tsMs: 700 }); // удар в 700
    session.handleEvent(noteEvent(69, 0)); // нота мелодии start 100
    session.closeLoopNow();

    const closed = session.state().rhythm.pattern;
    expect(closed.cycleMs).toBeGreaterThan(0);

    session.setCycleLength(2);
    const doubled = session.state().rhythm.pattern;
    expect(doubled.cycleMs).toBeCloseTo(closed.cycleMs * 2, 0);
    expect(doubled.hits).toHaveLength(2);
    expect(session.state().rhythm.melodyNotes).toBe(1);
  });

  it('setCycleLength ÷2 режет удары и ноты за новым концом', () => {
    const adapter = makeAdapter();
    const { port } = makePort();
    const session = createSession({
      registry: makeRegistry([adapter], [], {}, {}, [hitBinding()]),
      port,
      params: createDefaultParamBank(),
      createLoopScheduler: makeLoopScheduler(),
    });

    session.setRecording(true); // лупер «вкл»: тесту нужна запись в луп
    session.handleEvent(triggerEvent()); // 300
    session.handleEvent({ ...triggerEvent(), tsMs: 1500 }); // 1500
    session.closeLoopNow();

    const closed = session.state().rhythm.pattern;
    const half = session.state();
    session.setCycleLength(0.5);

    const cut = session.state().rhythm.pattern;
    expect(cut.cycleMs).toBe(Math.round(closed.cycleMs / 2));
    // Удар за новым концом выброшен: остался один.
    expect(cut.hits.length).toBeLessThan(closed.hits.length);
    void half;
  });

  it('setCycleLength у открытого цикла — пустой номер', () => {
    const adapter = makeAdapter();
    const { port } = makePort();
    const session = createSession({
      registry: makeRegistry([adapter], []),
      port,
      params: createDefaultParamBank(),
      createLoopScheduler: makeLoopScheduler(),
    });

    expect(() => session.setCycleLength(0.5)).not.toThrow();
    expect(session.state().rhythm.pattern.cycleMs).toBe(0);
  });
});

describe('сессия: доступ к текущим привязкам', () => {
  it('bindings/actionBindings отражают setBindings', () => {
    const adapter = makeAdapter();
    const { port } = makePort();
    const session = createSession({
      registry: makeRegistry([adapter], [binding('test.axis', 'voice.level')]),
      port,
      params: createDefaultParamBank(),
    });

    expect(session.bindings().map((binding) => binding.id)).toEqual(['test.test.axis->voice.level']);

    const next = [binding('test.axis', 'voice.vibratoDepth')];
    session.setBindings(next);
    expect(session.bindings()).toEqual(next);
    expect(session.actionBindings()).toEqual([]);
  });
});
