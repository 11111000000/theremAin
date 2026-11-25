import { afterEach, describe, expect, it, vi } from 'vitest';

import { createPointerAdapter } from '~/infrastructure/adapters/pointerAdapter';
import type { AdapterContext, InputEvent } from '~/domain/bus/types';

type Listener = (event: unknown) => void;

/** Окно-заглушка: запоминает слушателей и умеет отправлять им события. */
const makeWindowStub = () => {
  const listeners = new Map<string, Set<Listener>>();
  const added: string[] = [];
  const removed: string[] = [];
  const stub = {
    addEventListener: (type: string, fn: Listener) => {
      const set = listeners.get(type) ?? new Set<Listener>();
      set.add(fn);
      listeners.set(type, set);
      added.push(type);
    },
    removeEventListener: (type: string, fn: Listener) => {
      listeners.get(type)?.delete(fn);
      removed.push(type);
    },
  };
  return { stub, listeners, added, removed, fire: (type: string, event: unknown) => {
    for (const fn of listeners.get(type) ?? []) fn(event);
  } };
};

const makeContext = (): {
  readonly ctx: AdapterContext;
  readonly events: InputEvent[];
  readonly logs: string[];
} => {
  const events: InputEvent[] = [];
  const logs: string[] = [];
  return {
    events,
    logs,
    ctx: {
      nowMs: () => 1000,
      emit: (event) => {
        events.push(event);
      },
      requestPermission: async () => true,
      log: (message) => {
        logs.push(message);
      },
    },
  };
};

const pointerEvent = (overrides: Partial<{ clientX: number; clientY: number; pressure: number }> = {}): PointerEvent => ({
  clientX: 0,
  clientY: 0,
  pressure: 0,
  ...overrides,
} as unknown as PointerEvent);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('pointerAdapter', () => {
  it('движение отдаёт оси x, y и давления', () => {
    const win = makeWindowStub();
    vi.stubGlobal('window', win.stub);
    vi.stubGlobal('innerWidth', 1000);
    vi.stubGlobal('innerHeight', 500);
    const adapter = createPointerAdapter();
    const { ctx, events } = makeContext();
    adapter.start(ctx);

    win.fire('pointermove', pointerEvent({ clientX: 250, clientY: 250, pressure: 0.4 }));

    const channels = events.filter((e) => e.kind === 'axis').map((e) => [e.channel, (e as { value: number }).value]);
    expect(channels).toContainEqual(['pointer.x', 0.25]);
    expect(channels).toContainEqual(['pointer.y', 0.5]);
    expect(channels).toContainEqual(['pointer.pressure', 0.4]);
  });

  it('касание отдаёт триггер с силой давления', () => {
    const win = makeWindowStub();
    vi.stubGlobal('window', win.stub);
    const adapter = createPointerAdapter();
    const { ctx, events } = makeContext();
    adapter.start(ctx);

    win.fire('pointerdown', pointerEvent({ pressure: 0.7 }));
    const tap = events.find((e) => e.kind === 'trigger');
    expect(tap).toMatchObject({ channel: 'pointer.tap', strength: 0.7, tsMs: 1000 });
  });

  it('мышь без давления даёт касание единичной силы', () => {
    const win = makeWindowStub();
    vi.stubGlobal('window', win.stub);
    const adapter = createPointerAdapter();
    const { ctx, events } = makeContext();
    adapter.start(ctx);

    win.fire('pointerdown', pointerEvent({ pressure: 0 }));
    expect(events.find((e) => e.kind === 'trigger')).toMatchObject({ strength: 0.5 });
  });

  it('отпускание возвращает давление в ноль', () => {
    const win = makeWindowStub();
    vi.stubGlobal('window', win.stub);
    const adapter = createPointerAdapter();
    const { ctx, events } = makeContext();
    adapter.start(ctx);

    win.fire('pointerup', {});
    const last = events[events.length - 1];
    expect(last).toMatchObject({ channel: 'pointer.pressure', value: 0 });
  });

  it('stop снимает слушателей: события больше не идут', () => {
    const win = makeWindowStub();
    vi.stubGlobal('window', win.stub);
    const adapter = createPointerAdapter();
    const { ctx, events } = makeContext();
    adapter.start(ctx);
    adapter.stop();

    win.fire('pointerdown', pointerEvent({ pressure: 0.5 }));
    expect(events).toHaveLength(0);
    expect(win.removed).toContain('pointerdown');
  });

  it('без окна источник тихо выключается', () => {
    const adapter = createPointerAdapter();
    const { ctx, events, logs } = makeContext();
    expect(() => adapter.start(ctx)).not.toThrow();
    expect(events).toHaveLength(0);
    expect(logs.join(' ')).toContain('выключен');
  });
});
