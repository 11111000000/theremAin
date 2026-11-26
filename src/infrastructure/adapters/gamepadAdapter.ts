/**
 * Адаптер геймпада: пульт как источник осей и кнопок (M6, FR-22).
 *
 * Каналы:
 *   `pad.axis0..3` — оси стиков (−1…1 нормированы как есть)
 *   `pad.button0..7` — триггеры: нажатие кнопки (сила — давление, если
 *     триггер аналоговый, иначе 1)
 *
 * Gamepad API — опросный, а не событийный: состояния читаются в цикле
 * кадров. Разрешения не требуется, источник автостартовый: без подключённого
 * пульта цикл просто не находит устройств и молчит.
 *
 * Кнопка — событие ПЕРЕХОДА (не нажата → нажата): удержание не должно
 * давать очередь триггеров, как и автоповтор клавиатуры.
 */

import type {
  AdapterContext,
  Capability,
  InputAdapter,
} from '~/domain/bus/types';

/** Сколько осей объявляем: четыре — стандартный пульт (2 стика). */
const AXIS_COUNT = 4;

/** Сколько кнопок объявляем: восьми хватает для ритма. */
const BUTTON_COUNT = 8;

/** Создать адаптер геймпада. Источник при создании не активен. */
export const createGamepadAdapter = (options?: { readonly sourceId?: string }): InputAdapter => {
  const sourceId = options?.sourceId ?? 'pad';

  const capabilities: readonly Capability[] = [
    ...Array.from({ length: AXIS_COUNT }, (_, index) => ({
      channel: `pad.axis${index}`,
      label: `Ось ${index}`,
      kind: 'axis' as const,
      range: { min: -1, max: 1 },
    })),
    ...Array.from({ length: BUTTON_COUNT }, (_, index) => ({
      channel: `pad.button${index}`,
      label: `Кнопка ${index}`,
      kind: 'trigger' as const,
    })),
  ];

  let context: AdapterContext | null = null;
  let frameHandle: number | null = null;
  /** Состояние кнопок прошлого кадра: триггер — на переход 0 → 1. */
  const pressed = new Map<number, boolean>();

  const poll = (): void => {
    const ctx = context;
    if (ctx === null) return;
    frameHandle = requestAnimationFrame(poll);

    const gamepads = globalThis.navigator?.getGamepads?.() ?? [];
    const gamepad = [...gamepads].find((candidate) => candidate !== null);
    if (gamepad === undefined) return;

    for (let axis = 0; axis < AXIS_COUNT; axis += 1) {
      const value = gamepad.axes[axis];
      if (value === undefined || !Number.isFinite(value)) continue;
      ctx.emit({
        kind: 'axis',
        source: sourceId,
        channel: `pad.axis${axis}`,
        value,
        tsMs: ctx.nowMs(),
        confidence: 1,
      });
    }

    for (let button = 0; button < BUTTON_COUNT; button += 1) {
      const state = gamepad.buttons[button];
      const isPressed = state?.pressed ?? false;
      const wasPressed = pressed.get(button) ?? false;
      if (isPressed && !wasPressed) {
        const strength = state !== undefined && state.value > 0 ? state.value : 1;
        ctx.emit({
          kind: 'trigger',
          source: sourceId,
          channel: `pad.button${button}`,
          tsMs: ctx.nowMs(),
          strength,
        });
      }
      pressed.set(button, isPressed);
    }
  };

  return {
    id: sourceId,
    title: 'Геймпад',
    capabilities,

    start: (ctx: AdapterContext): void => {
      context = ctx;
      pressed.clear();
      if (typeof requestAnimationFrame !== 'function') {
        ctx.log('Геймпад: цикл кадров недоступен — источник выключен');
        return;
      }
      frameHandle = requestAnimationFrame(poll);
    },

    stop: (): void => {
      if (frameHandle !== null) {
        cancelAnimationFrame(frameHandle);
        frameHandle = null;
      }
      pressed.clear();
      context = null;
    },
  };
};
