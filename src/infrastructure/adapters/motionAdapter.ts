/**
 * Адаптер датчиков устройства: наклон и встряхивание телефона.
 *
 * Каналы:
 *   `motion.tilt`  — ось: наклон (beta −90…90 → 0…1)
 *   `motion.yaw`   — ось: поворот вокруг вертикали (alpha 0…360 → 0…1)
 *   `motion.accel` — ось: избыток ускорения над гравитацией (0…1)
 *   `motion.shake` — триггер: встряхивание (порог + дебаунс)
 *
 * Разрешение: iOS 13+ требует явного `requestPermission()` И для
 * DeviceOrientationEvent, И для DeviceMotionEvent. Отказ — не ошибка
 * приложения: инструмент остаётся рабочим без этого источника.
 *
 * Гравитация: держащий в руке телефон показывает ~9.8 м/с² постоянно, и
 * «ноль оси» — это покой, а не свободное падение. Поэтому ось и триггер
 * смотрят на ИЗБЫТОК ускорения над гравитацией, а не на модуль.
 */

import type {
  AdapterContext,
  Capability,
  InputAdapter,
} from '~/domain/bus/types';

/** Ускорение свободного падения, м/с²: baseline покоя в руке. */
const GRAVITY_M_S2 = 9.81;

/** Порог встряхивания: избыток ускорения, м/с². */
const SHAKE_THRESHOLD_M_S2 = 12;

/** Минимальный интервал между триггерами встряхивания, мс. */
const SHAKE_DEBOUNCE_MS = 250;

/** Избыток ускорения, дающий единицу оси, м/с². */
const ACCEL_FULL_SCALE_M_S2 = 20;

/** Создать адаптер движения. Источник при создании не активен. */
export const createMotionAdapter = (options?: { readonly sourceId?: string }): InputAdapter => {
  const sourceId = options?.sourceId ?? 'motion';

  const capabilities: readonly Capability[] = [
    { channel: 'motion.tilt', label: 'Наклон устройства', kind: 'axis', range: { min: 0, max: 1 } },
    { channel: 'motion.yaw', label: 'Поворот устройства', kind: 'axis', range: { min: 0, max: 1 } },
    { channel: 'motion.accel', label: 'Сила встряхивания', kind: 'axis', range: { min: 0, max: 1 } },
    { channel: 'motion.shake', label: 'Встряхивание', kind: 'trigger' },
  ];

  let context: AdapterContext | null = null;
  /** Момент последнего триггера встряхивания: мс аудио-часов. */
  let lastShakeMs: number | null = null;

  const clamp01 = (value: number): number => (value < 0 ? 0 : value > 1 ? 1 : value);

  /** iOS-разрешение, если API его требует; true — можно слушать. */
  const requestDevicePermission = async (ctor: unknown): Promise<boolean> => {
    const permission = (ctor as { requestPermission?: () => Promise<'granted' | 'denied'> })
      .requestPermission;
    if (typeof permission !== 'function') return true;
    try {
      return (await permission.call(ctor)) === 'granted';
    } catch {
      return false;
    }
  };

  const onOrientation = (event: DeviceOrientationEvent): void => {
    const ctx = context;
    if (ctx === null) return;
    const { beta, gamma, alpha } = event;
    if (beta !== null) {
      ctx.emit({
        kind: 'axis',
        source: sourceId,
        channel: 'motion.tilt',
        value: clamp01((beta + 90) / 180),
        tsMs: ctx.nowMs(),
        confidence: 1,
      });
    }
    if (gamma !== null && beta === null) {
      // Только gamma (без beta) — тоже наклон: не теряем устройство,
      // которое не отдаёт beta.
      ctx.emit({
        kind: 'axis',
        source: sourceId,
        channel: 'motion.tilt',
        value: clamp01((gamma + 90) / 180),
        tsMs: ctx.nowMs(),
        confidence: 1,
      });
    }
    if (alpha !== null) {
      ctx.emit({
        kind: 'axis',
        source: sourceId,
        channel: 'motion.yaw',
        value: alpha / 360,
        tsMs: ctx.nowMs(),
        confidence: 1,
      });
    }
  };

  const onMotion = (event: DeviceMotionEvent): void => {
    const ctx = context;
    if (ctx === null) return;
    const g = event.accelerationIncludingGravity ?? event.acceleration;
    if (g === null) return;
    const { x, y, z } = g;
    if (x === null || y === null || z === null) return;

    const magnitude = Math.hypot(x, y, z);
    const excess = magnitude - GRAVITY_M_S2;
    ctx.emit({
      kind: 'axis',
      source: sourceId,
      channel: 'motion.accel',
      value: clamp01(excess / ACCEL_FULL_SCALE_M_S2),
      tsMs: ctx.nowMs(),
      confidence: 1,
    });

    const nowMs = ctx.nowMs();
    if (
      excess >= SHAKE_THRESHOLD_M_S2
      && (lastShakeMs === null || nowMs - lastShakeMs >= SHAKE_DEBOUNCE_MS)
    ) {
      lastShakeMs = nowMs;
      ctx.emit({
        kind: 'trigger',
        source: sourceId,
        channel: 'motion.shake',
        tsMs: nowMs,
        strength: clamp01(excess / ACCEL_FULL_SCALE_M_S2),
      });
    }
  };

  return {
    id: sourceId,
    title: 'Движение устройства',
    capabilities,

    start: async (ctx: AdapterContext): Promise<void> => {
      const target = globalThis.window;
      if (target === undefined) {
        ctx.log('Движение: окна нет — источник выключен');
        return;
      }

      const orientationCtor = (globalThis as { DeviceOrientationEvent?: unknown }).DeviceOrientationEvent;
      const motionCtor = (globalThis as { DeviceMotionEvent?: unknown }).DeviceMotionEvent;
      if (orientationCtor === undefined && motionCtor === undefined) {
        ctx.log('Движение: датчики недоступны на этом устройстве — источник выключен');
        return;
      }

      const orientationOk = orientationCtor === undefined
        || await requestDevicePermission(orientationCtor);
      const motionOk = motionCtor === undefined
        || await requestDevicePermission(motionCtor);
      if (!orientationOk || !motionOk) {
        ctx.log('Движение: доступ не выдан — источник выключен');
        return;
      }

      context = ctx;
      lastShakeMs = null;
      if (orientationCtor !== undefined) target.addEventListener('deviceorientation', onOrientation);
      if (motionCtor !== undefined) target.addEventListener('devicemotion', onMotion);
    },

    stop: (): void => {
      const target = globalThis.window;
      if (target !== undefined) {
        target.removeEventListener('deviceorientation', onOrientation);
        target.removeEventListener('devicemotion', onMotion);
      }
      context = null;
      lastShakeMs = null;
    },
  };
};
