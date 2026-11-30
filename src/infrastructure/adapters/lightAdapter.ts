/**
 * Адаптер света и близости (M8).
 *
 * Каналы:
 *   `light.level`     — ось: освещённость (0…1 по шкале люкс)
 *   `light.proximity` — триггер: объект рядом (переход «далеко → близко»)
 *
 * Доступность — узкая (docs/INPUT-BUS.md §6): `AmbientLightSensor` есть
 * только в Chrome за флагом, `Proximity` — только на Android-Chrome. Решение
 * владельца — оба входят в MVP, поэтому адаптер написан, но НЕ обещает
 * работу везде: где API нет, источник тихо выключается и говорит об этом в
 * журнале, а инструмент остаётся рабочим.
 *
 * Близость — событие ПЕРЕХОДА: «рядом» держится долго, и каждый кадр в
 * соседстве — это не новый удар, а тот же самый.
 */

import type {
  AdapterContext,
  Capability,
  InputAdapter,
} from '~/domain/bus/types';

/** Освещённость ниже этого — «темно», шкала полна. */
const LIGHT_MIN_LUX = 5;

/** Освещённость выше этого — «ярко», шкала пуста. */
const LIGHT_MAX_LUX = 1000;

/** Датчик, похожий на AmbientLightSensor/ProximitySensor. */
export type LightSensorLike = {
  /** Люксы (только для датчика света). */
  readonly illuminance?: number;
  /**
   * Приближение (только для датчика близости).
   *
   * Разные браузеры отдают по-разному: `true` (ProximitySensor) или 0/1
   * (Generic Sensor API), поэтому значение — «истина или число».
   */
  readonly value?: boolean | number;
  addEventListener: (type: 'reading', listener: () => void) => void;
  removeEventListener: (type: 'reading', listener: () => void) => void;
  start: () => void;
  stop: () => void;
};

export type LightAdapterOptions = {
  readonly sourceId?: string;
  /** Фабрика датчика света; по умолчанию — AmbientLightSensor. */
  readonly createLightSensor?: () => LightSensorLike | null;
  /** Фабрика датчика близости; по умолчанию — ProximitySensor. */
  readonly createProximitySensor?: () => LightSensorLike | null;
};

const clamp01 = (value: number): number => (value < 0 ? 0 : value > 1 ? 1 : value);

/** Создать адаптер. Источник при создании не активен. */
export const createLightAdapter = (options?: LightAdapterOptions): InputAdapter => {
  const sourceId = options?.sourceId ?? 'light';

  const capabilities: readonly Capability[] = [
    { channel: 'light.level', label: 'Освещённость', kind: 'axis', range: { min: 0, max: 1 } },
    { channel: 'light.proximity', label: 'Объект рядом', kind: 'trigger' },
  ];

  let context: AdapterContext | null = null;
  let lightSensor: LightSensorLike | null = null;
  let proximitySensor: LightSensorLike | null = null;
  /** Был ли объект рядом: без этого соседство не порождает событий. */
  let near = false;

  const defaultLightFactory = (): LightSensorLike | null => {
    const ctor = (globalThis as { AmbientLightSensor?: new () => LightSensorLike }).AmbientLightSensor;
    return ctor === undefined ? null : new ctor();
  };

  const defaultProximityFactory = (): LightSensorLike | null => {
    const ctor = (globalThis as { ProximitySensor?: new () => LightSensorLike }).ProximitySensor;
    return ctor === undefined ? null : new ctor();
  };

  const createLight = options?.createLightSensor ?? defaultLightFactory;
  const createProximity = options?.createProximitySensor ?? defaultProximityFactory;

  const onLightReading = (): void => {
    const ctx = context;
    if (ctx === null || lightSensor === null) return;
    const lux = lightSensor.illuminance;
    if (lux === undefined || !Number.isFinite(lux)) return;
    ctx.emit({
      kind: 'axis',
      source: sourceId,
      channel: 'light.level',
      value: clamp01((lux - LIGHT_MIN_LUX) / (LIGHT_MAX_LUX - LIGHT_MIN_LUX)),
      tsMs: ctx.nowMs(),
      confidence: 1,
    });
  };

  const onProximityReading = (): void => {
    const ctx = context;
    if (ctx === null || proximitySensor === null) return;
    const value = proximitySensor.value;
    if (value === undefined) return;
    const isNear = value === true || value === 1;
    if (typeof value !== 'boolean' && typeof value !== 'number') return;
    if (isNear === near) return;
    near = isNear;
    // Событие — только появление объекта: «далеко» интереса не представляет.
    if (isNear) {
      ctx.emit({
        kind: 'trigger',
        source: sourceId,
        channel: 'light.proximity',
        tsMs: ctx.nowMs(),
        strength: 1,
      });
    }
  };

  return {
    id: sourceId,
    title: 'Свет и близость',
    capabilities,
    // Датчики устройства включаются по кнопке: часть из них — под флагом,
    // и человек должен знать, что включил.
    autoStart: false,

    start: (ctx: AdapterContext): void => {
      context = ctx;
      near = false;

      lightSensor = createLight();
      proximitySensor = createProximity();

      if (lightSensor === null && proximitySensor === null) {
        ctx.log('Свет и близость: датчики недоступны на этом устройстве — источник выключен');
        context = null;
        return;
      }

      if (lightSensor !== null) {
        lightSensor.addEventListener('reading', onLightReading);
        lightSensor.start();
      }
      if (proximitySensor !== null) {
        proximitySensor.addEventListener('reading', onProximityReading);
        proximitySensor.start();
      }
    },

    stop: (): void => {
      lightSensor?.removeEventListener('reading', onLightReading);
      lightSensor?.stop();
      lightSensor = null;
      proximitySensor?.removeEventListener('reading', onProximityReading);
      proximitySensor?.stop();
      proximitySensor = null;
      near = false;
      context = null;
    },
  };
};
