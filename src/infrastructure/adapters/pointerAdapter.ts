/**
 * Адаптер касания и мыши: палец/курсор как источник осей.
 *
 * Каналы:
 *   `pointer.x`        — ось: позиция по горизонтали (0…1 по ширине окна)
 *   `pointer.y`        — ось: позиция по вертикали (0…1 по высоте окна)
 *   `pointer.pressure` — ось: давление (0…1; у мыши без давления — 0.5 при
 *                        нажатой кнопке, как в PointerEvent.pressure)
 *   `pointer.tap`      — триггер: касание (pointerdown)
 *
 * Адаптер не знает, что такое «высота» или «громкость»: связь канала с
 * параметром решает привязка. Разрешение не нужно: PointerEvent не требует
 * пользовательского согласия.
 *
 * Позиция отдаётся на каждый pointermove без прореживания: события браузер
 * и так выдаёт раз в кадр, а лишняя нормализация здесь — потеря точности
 * без пользы. Кто хочет реже — привязка с мёртвой зоной.
 */

import type {
  AdapterContext,
  Capability,
  InputAdapter,
} from '~/domain/bus/types';

/** Нейтральное давление мыши: PointerEvent.pressure для нажатой кнопки. */
const MOUSE_PRESSED_PRESSURE = 0.5;

/** Создать адаптер касания. Источник при создании не активен. */
export const createPointerAdapter = (options?: { readonly sourceId?: string }): InputAdapter => {
  const sourceId = options?.sourceId ?? 'pointer';

  const capabilities: readonly Capability[] = [
    { channel: 'pointer.x', label: 'Палец: по горизонтали', kind: 'axis', range: { min: 0, max: 1 } },
    { channel: 'pointer.y', label: 'Палец: по вертикали', kind: 'axis', range: { min: 0, max: 1 } },
    { channel: 'pointer.pressure', label: 'Давление', kind: 'axis', range: { min: 0, max: 1 } },
    { channel: 'pointer.tap', label: 'Касание', kind: 'trigger' },
  ];

  let context: AdapterContext | null = null;

  const onMove = (event: PointerEvent): void => {
    const ctx = context;
    if (ctx === null) return;
    const width = globalThis.innerWidth || 1;
    const height = globalThis.innerHeight || 1;
    ctx.emit({
      kind: 'axis',
      source: sourceId,
      channel: 'pointer.x',
      value: event.clientX / width,
      tsMs: ctx.nowMs(),
      confidence: 1,
    });
    ctx.emit({
      kind: 'axis',
      source: sourceId,
      channel: 'pointer.y',
      value: event.clientY / height,
      tsMs: ctx.nowMs(),
      confidence: 1,
    });
    ctx.emit({
      kind: 'axis',
      source: sourceId,
      channel: 'pointer.pressure',
      value: event.pressure,
      tsMs: ctx.nowMs(),
      confidence: 1,
    });
  };

  const onDown = (event: PointerEvent): void => {
    const ctx = context;
    if (ctx === null) return;
    // У мыши давление часто нулевое: касание без давления — это всё равно
    // касание, и сила единица честнее нуля.
    const strength = event.pressure > 0 ? event.pressure : MOUSE_PRESSED_PRESSURE;
    ctx.emit({
      kind: 'trigger',
      source: sourceId,
      channel: 'pointer.tap',
      tsMs: ctx.nowMs(),
      strength,
    });
  };

  const onUp = (): void => {
    const ctx = context;
    if (ctx === null) return;
    ctx.emit({
      kind: 'axis',
      source: sourceId,
      channel: 'pointer.pressure',
      value: 0,
      tsMs: ctx.nowMs(),
      confidence: 1,
    });
  };

  return {
    id: sourceId,
    title: 'Касание и мышь',
    capabilities,

    start: (ctx: AdapterContext): void => {
      context = ctx;
      const target = globalThis.window;
      if (target === undefined) {
        ctx.log('Касание: окна нет — источник выключен');
        return;
      }
      target.addEventListener('pointermove', onMove);
      target.addEventListener('pointerdown', onDown);
      target.addEventListener('pointerup', onUp);
      target.addEventListener('pointercancel', onUp);
    },

    stop: (): void => {
      const target = globalThis.window;
      if (target !== undefined) {
        target.removeEventListener('pointermove', onMove);
        target.removeEventListener('pointerdown', onDown);
        target.removeEventListener('pointerup', onUp);
        target.removeEventListener('pointercancel', onUp);
      }
      context = null;
    },
  };
};
