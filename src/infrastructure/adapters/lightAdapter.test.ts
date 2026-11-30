import { describe, expect, it } from 'vitest';

import { createLightAdapter } from '~/infrastructure/adapters/lightAdapter';
import type { LightSensorLike } from '~/infrastructure/adapters/lightAdapter';
import type { AdapterContext, InputEvent } from '~/domain/bus/types';

/** Датчик-заглушка: хранит слушателя и умеет «прочитать» значение. */
const makeSensor = (initial: { illuminance?: number; value?: boolean } = {}) => {
  let listener: (() => void) | null = null;
  const sensor = {
    illuminance: initial.illuminance,
    value: initial.value,
    started: false,
    stopped: false,
    addEventListener: (_type: 'reading', fn: () => void) => {
      listener = fn;
    },
    removeEventListener: () => {
      listener = null;
    },
    start: () => {
      sensor.started = true;
    },
    stop: () => {
      sensor.stopped = true;
    },
    read: (values: { illuminance?: number; value?: boolean }) => {
      if (values.illuminance !== undefined) sensor.illuminance = values.illuminance;
      if (values.value !== undefined) sensor.value = values.value;
      listener?.();
    },
  };
  return sensor;
};

const makeContext = (): { ctx: AdapterContext; events: InputEvent[]; logs: string[] } => {
  const events: InputEvent[] = [];
  const logs: string[] = [];
  return {
    events,
    logs,
    ctx: {
      nowMs: () => 4000,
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

describe('lightAdapter', () => {
  it('освещённость переводится в шкалу 0…1', () => {
    const light = makeSensor();
    const adapter = createLightAdapter({
      createLightSensor: () => light as unknown as LightSensorLike,
      createProximitySensor: () => null,
    });
    const { ctx, events } = makeContext();

    adapter.start(ctx);
    light.read({ illuminance: 1000 });
    light.read({ illuminance: 5 });

    const axes = events.filter((e) => e.kind === 'axis').map((e) => (e as { value: number }).value);
    expect(axes[0]).toBe(1);
    expect(axes[1]).toBe(0);
  });

  it('близость — событие появления, а не удержания', () => {
    const proximity = makeSensor();
    const adapter = createLightAdapter({
      createLightSensor: () => null,
      createProximitySensor: () => proximity as unknown as LightSensorLike,
    });
    const { ctx, events } = makeContext();

    adapter.start(ctx);
    proximity.read({ value: true });
    proximity.read({ value: true });
    proximity.read({ value: false });
    proximity.read({ value: true });

    const triggers = events.filter((e) => e.kind === 'trigger');
    expect(triggers).toHaveLength(2);
    expect(triggers[0]).toMatchObject({ channel: 'light.proximity', strength: 1 });
  });

  it('датчиков нет — тихий журнал, источник выключен', () => {
    const adapter = createLightAdapter({
      createLightSensor: () => null,
      createProximitySensor: () => null,
    });
    const { ctx, logs, events } = makeContext();

    adapter.start(ctx);

    expect(logs.join(' ')).toContain('недоступны');
    expect(events).toHaveLength(0);
  });

  it('stop снимает слушателей и останавливает датчики', () => {
    const light = makeSensor();
    const proximity = makeSensor();
    const adapter = createLightAdapter({
      createLightSensor: () => light as unknown as LightSensorLike,
      createProximitySensor: () => proximity as unknown as LightSensorLike,
    });
    const { ctx, events } = makeContext();

    adapter.start(ctx);
    adapter.stop();
    light.read({ illuminance: 500 });
    proximity.read({ value: true });

    expect(light.stopped).toBe(true);
    expect(proximity.stopped).toBe(true);
    expect(events).toHaveLength(0);
  });

  it('источник включается по кнопке, а не вместе с сессией', () => {
    const adapter = createLightAdapter();
    expect(adapter.autoStart).toBe(false);
    expect(adapter.capabilities.map((c) => c.channel)).toEqual(['light.level', 'light.proximity']);
  });
});
