import { afterEach, describe, expect, it, vi } from 'vitest';

import { createKeysAdapter } from '~/infrastructure/adapters/keysAdapter';
import type { AdapterContext, InputEvent } from '~/domain/bus/types';

type Listener = (event: unknown) => void;

const makeWindowStub = () => {
  const listeners = new Map<string, Set<Listener>>();
  const stub = {
    addEventListener: (type: string, fn: Listener) => {
      const set = listeners.get(type) ?? new Set<Listener>();
      set.add(fn);
      listeners.set(type, set);
    },
    removeEventListener: (type: string, fn: Listener) => {
      listeners.get(type)?.delete(fn);
    },
  };
  return { stub, fire: (type: string, event: unknown) => {
    for (const fn of listeners.get(type) ?? []) fn(event);
  } };
};

const makeContext = (nowMs: () => number): {
  readonly ctx: AdapterContext;
  readonly events: InputEvent[];
} => {
  const events: InputEvent[] = [];
  return {
    events,
    ctx: {
      nowMs,
      emit: (event) => {
        events.push(event);
      },
      requestPermission: async () => true,
      log: () => undefined,
    },
  };
};

const keyEvent = (code: string, repeat = false): KeyboardEvent =>
  ({ code, repeat } as unknown as KeyboardEvent);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('keysAdapter', () => {
  it('нажатие отдаёт триггер с кодом клавиши', () => {
    const win = makeWindowStub();
    vi.stubGlobal('window', win.stub);
    const adapter = createKeysAdapter();
    const { ctx, events } = makeContext(() => 1000);
    adapter.start(ctx);

    win.fire('keydown', keyEvent('KeyA'));

    const trigger = events.find((e) => e.kind === 'trigger');
    expect(trigger).toMatchObject({ channel: 'keys.key', strength: 1, label: 'KeyA', tsMs: 1000 });
  });

  it('автоповтор не даёт ни триггера, ни скорости', () => {
    const win = makeWindowStub();
    vi.stubGlobal('window', win.stub);
    const adapter = createKeysAdapter();
    const { ctx, events } = makeContext(() => 1000);
    adapter.start(ctx);

    win.fire('keydown', keyEvent('KeyA', true));

    expect(events).toHaveLength(0);
  });

  it('скорость набора нормирована к максимуму 10 кл/с', () => {
    const win = makeWindowStub();
    vi.stubGlobal('window', win.stub);
    let clock = 0;
    const adapter = createKeysAdapter();
    const { ctx, events } = makeContext(() => clock);
    adapter.start(ctx);

    // Пять клавиш в окне 2 с → 2.5 кл/с → 0.25 шкалы: окно сглаживает
    // всплеск набора, и это сознательно — темп «печатаю/молчу» читается
    // по паре секунд, а не по интервалу двух клавиш.
    for (let i = 0; i < 5; i += 1) {
      clock = i * 100;
      win.fire('keydown', keyEvent(`Key${i}`));
    }
    const rate = events.filter((e) => e.kind === 'axis').at(-1);
    expect(rate).toMatchObject({ channel: 'keys.rate', value: 0.25 });
  });

  it('окно скорости скользящее: старые нажатия выпадают', () => {
    const win = makeWindowStub();
    vi.stubGlobal('window', win.stub);
    let clock = 0;
    const adapter = createKeysAdapter();
    const { ctx, events } = makeContext(() => clock);
    adapter.start(ctx);

    for (let i = 0; i < 5; i += 1) {
      clock = i * 100;
      win.fire('keydown', keyEvent(`Key${i}`));
    }
    // Через 3 секунды от первого нажатия в окне — только последнее.
    clock = 3000;
    win.fire('keydown', keyEvent('KeyZ'));
    const rate = events.filter((e) => e.kind === 'axis').at(-1);
    expect(rate).toMatchObject({ value: 0.05 });
  });

  it('stop снимает слушателей и чистит окно скорости', () => {
    const win = makeWindowStub();
    vi.stubGlobal('window', win.stub);
    const adapter = createKeysAdapter();
    const { ctx, events } = makeContext(() => 0);
    adapter.start(ctx);
    adapter.stop();

    win.fire('keydown', keyEvent('KeyA'));
    expect(events).toHaveLength(0);
  });
});
