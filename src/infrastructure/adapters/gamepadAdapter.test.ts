import { afterEach, describe, expect, it, vi } from 'vitest';

import { createGamepadAdapter } from '~/infrastructure/adapters/gamepadAdapter';
import type { AdapterContext, InputEvent } from '~/domain/bus/types';

type Listener = () => void;

const makeEnvironment = () => {
  const frames: Listener[] = [];
  let now = 0;
  const gamepad = {
    axes: [0, 0, 0, 0] as number[],
    buttons: Array.from({ length: 8 }, () => ({ pressed: false, value: 0 })),
  };
  vi.stubGlobal('navigator', { getGamepads: () => [null, gamepad] });
  vi.stubGlobal('requestAnimationFrame', (listener: Listener) => {
    frames.push(listener);
    return frames.length;
  });
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
  vi.stubGlobal('performance', { now: () => now });
  const tick = () => {
    now += 16;
    const listener = frames[frames.length - 1];
    frames.length = 0;
    listener?.();
  };
  return { gamepad, tick };
};

const makeContext = (): {
  readonly ctx: AdapterContext;
  readonly events: InputEvent[];
} => {
  const events: InputEvent[] = [];
  return {
    events,
    ctx: {
      nowMs: () => 7000,
      emit: (event) => {
        events.push(event);
      },
      requestPermission: async () => true,
      log: () => undefined,
    },
  };
};

const press = (gamepad: { buttons: { pressed: boolean; value: number }[] }, index: number, value = 1): void => {
  const button = gamepad.buttons[index];
  if (button === undefined) return;
  button.pressed = true;
  button.value = value;
};

const release = (gamepad: { buttons: { pressed: boolean; value: number }[] }, index: number): void => {
  const button = gamepad.buttons[index];
  if (button === undefined) return;
  button.pressed = false;
  button.value = 0;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('gamepadAdapter', () => {
  it('оси стиков отдаются каждый кадр', () => {
    const env = makeEnvironment();
    env.gamepad.axes = [0.5, -1, 0, 0.25];
    const adapter = createGamepadAdapter();
    const { ctx, events } = makeContext();

    adapter.start(ctx);
    env.tick();

    const axes = events.filter((e) => e.kind === 'axis').map((e) => [(e as { channel: string }).channel, (e as { value: number }).value]);
    expect(axes).toContainEqual(['pad.axis0', 0.5]);
    expect(axes).toContainEqual(['pad.axis1', -1]);
    expect(axes).toContainEqual(['pad.axis3', 0.25]);
  });

  it('кнопка — триггер на переход, удержание не повторяется', () => {
    const env = makeEnvironment();
    const adapter = createGamepadAdapter();
    const { ctx, events } = makeContext();

    adapter.start(ctx);
    press(env.gamepad, 2, 0.7);
    env.tick();
    env.tick(); // удержание
    release(env.gamepad, 2);
    env.tick();
    press(env.gamepad, 2, 1);
    env.tick();

    const pinches = events.filter((e) => e.kind === 'trigger');
    expect(pinches).toHaveLength(2);
    expect(pinches[0]).toMatchObject({ channel: 'pad.button2', strength: 0.7 });
  });

  it('без подключённого пульта — тишина, но без падений', () => {
    vi.stubGlobal('navigator', { getGamepads: () => [null, null] });
    const adapter = createGamepadAdapter();
    const { ctx, events } = makeContext();

    adapter.start(ctx);

    expect(events).toHaveLength(0);
  });

  it('stop снимает цикл', () => {
    const env = makeEnvironment();
    const adapter = createGamepadAdapter();
    const { ctx, events } = makeContext();

    adapter.start(ctx);
    adapter.stop();
    env.tick();

    expect(events).toHaveLength(0);
  });
});
