import { afterEach, describe, expect, it, vi } from 'vitest';

import { createMotionAdapter } from '~/infrastructure/adapters/motionAdapter';
import type { AdapterContext, InputEvent } from '~/domain/bus/types';

type Listener = (event: unknown) => void;

const makeWindowStub = () => {
  const listeners = new Map<string, Set<Listener>>();
  const added: string[] = [];
  const stub = {
    addEventListener: (type: string, fn: Listener) => {
      listeners.set(type, (listeners.get(type) ?? new Set<Listener>()).add(fn));
      added.push(type);
    },
    removeEventListener: (type: string, _fn: Listener) => {
      listeners.delete(type);
    },
  };
  return { stub, added, fire: (type: string, event: unknown) => {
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

const orientationEvent = (values: { beta?: number | null; gamma?: number | null; alpha?: number | null }): DeviceOrientationEvent =>
  ({ beta: null, gamma: null, alpha: null, ...values } as unknown as DeviceOrientationEvent);

const motionEvent = (x: number, y = 0, z = 0): DeviceMotionEvent =>
  ({ accelerationIncludingGravity: { x, y, z }, acceleration: null } as unknown as DeviceMotionEvent);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('motionAdapter', () => {
  it('без датчиков источник тихо выключается', async () => {
    vi.stubGlobal('window', makeWindowStub().stub);
    const adapter = createMotionAdapter();
    const { ctx, logs } = makeContext();

    await adapter.start(ctx);

    expect(logs.join(' ')).toContain('недоступны');
  });

  it('наклон и поворот превращаются в оси 0…1', async () => {
    const win = makeWindowStub();
    vi.stubGlobal('window', win.stub);
    vi.stubGlobal('DeviceOrientationEvent', {});
    vi.stubGlobal('DeviceMotionEvent', {});
    const adapter = createMotionAdapter();
    const { ctx, events } = makeContext();

    await adapter.start(ctx);
    win.fire('deviceorientation', orientationEvent({ beta: 45, alpha: 180 }));

    const axes = events.filter((e) => e.kind === 'axis').map((e) => [e.channel, (e as { value: number }).value]);
    expect(axes).toContainEqual(['motion.tilt', 0.75]); // (45+90)/180
    expect(axes).toContainEqual(['motion.yaw', 0.5]); // 180/360
  });

  it('устройство без beta отдаёт наклон через gamma', async () => {
    const win = makeWindowStub();
    vi.stubGlobal('window', win.stub);
    vi.stubGlobal('DeviceOrientationEvent', {});
    vi.stubGlobal('DeviceMotionEvent', {});
    const adapter = createMotionAdapter();
    const { ctx, events } = makeContext();

    await adapter.start(ctx);
    win.fire('deviceorientation', orientationEvent({ gamma: -45 }));

    const tilt = events.find((e) => e.kind === 'axis');
    expect(tilt).toMatchObject({ channel: 'motion.tilt', value: 0.25 }); // (−45+90)/180
  });

  it('избыток ускорения над гравитацией даёт ось и триггер', async () => {
    const win = makeWindowStub();
    vi.stubGlobal('window', win.stub);
    vi.stubGlobal('DeviceOrientationEvent', {});
    vi.stubGlobal('DeviceMotionEvent', {});
    const adapter = createMotionAdapter();
    const { ctx, events } = makeContext();

    await adapter.start(ctx);
    win.fire('devicemotion', motionEvent(9.81, 0, 0)); // покой в руке
    win.fire('devicemotion', motionEvent(29.81, 0, 0)); // избыток 20 м/с²

    const accel = events.filter((e) => e.kind === 'axis').at(-1);
    expect(accel).toMatchObject({ channel: 'motion.accel', value: 1 });
    const shake = events.find((e) => e.kind === 'trigger');
    expect(shake).toMatchObject({ channel: 'motion.shake', strength: 1 });
  });

  it('покой в руке — не встряхивание', async () => {
    const win = makeWindowStub();
    vi.stubGlobal('window', win.stub);
    vi.stubGlobal('DeviceOrientationEvent', {});
    vi.stubGlobal('DeviceMotionEvent', {});
    const adapter = createMotionAdapter();
    const { ctx, events } = makeContext();

    await adapter.start(ctx);
    win.fire('devicemotion', motionEvent(9.81, 0, 0));

    expect(events.find((e) => e.kind === 'trigger')).toBeUndefined();
  });

  it('дебаунс держит встряхивания не чаще 250 мс', async () => {
    const win = makeWindowStub();
    vi.stubGlobal('window', win.stub);
    vi.stubGlobal('DeviceOrientationEvent', {});
    vi.stubGlobal('DeviceMotionEvent', {});
    const adapter = createMotionAdapter();
    const { ctx, events } = makeContext();

    await adapter.start(ctx);
    win.fire('devicemotion', motionEvent(29.81, 0, 0));
    // nowMs неизменен: 0 мс после первого триггера — рефрактер глушит.
    win.fire('devicemotion', motionEvent(29.81, 0, 0));

    expect(events.filter((e) => e.kind === 'trigger')).toHaveLength(1);
  });

  it('отказ в разрешении выключает источник без слушателей', async () => {
    const win = makeWindowStub();
    vi.stubGlobal('window', win.stub);
    vi.stubGlobal('DeviceOrientationEvent', { requestPermission: async () => 'denied' });
    vi.stubGlobal('DeviceMotionEvent', {});
    const adapter = createMotionAdapter();
    const { ctx, logs } = makeContext();

    await adapter.start(ctx);

    expect(logs.join(' ')).toContain('не выдан');
    expect(win.added).toHaveLength(0);
  });

  it('бросок исключения в разрешении — тоже тихий отказ', async () => {
    const win = makeWindowStub();
    vi.stubGlobal('window', win.stub);
    vi.stubGlobal('DeviceOrientationEvent', {
      requestPermission: async () => {
        throw new Error('no gesture');
      },
    });
    vi.stubGlobal('DeviceMotionEvent', {});
    const adapter = createMotionAdapter();
    const { ctx, logs } = makeContext();

    await expect(adapter.start(ctx)).resolves.toBeUndefined();
    expect(logs.join(' ')).toContain('не выдан');
    expect(win.added).toHaveLength(0);
  });
});
