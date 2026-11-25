/**
 * Адаптер клавиатуры: набор текста как ритмический вход.
 *
 * Каналы:
 *   `keys.key`  — триггер: нажатие клавиши (label = event.code)
 *   `keys.rate` — ось: скорость набора (клавиш/с за скользящее окно)
 *
 * Автоповтор (удержание клавиши) игнорируется: это не игра, а один удар —
 * иначе удержание превратилось бы в пулемёт триггеров. Скорость считается
 * по окну, а не «мгновенно»: разница между «печатаю» и «молчу» — это
 * количество за пару секунд, а не интервал между двумя клавишами.
 */

import type {
  AdapterContext,
  Capability,
  InputAdapter,
} from '~/domain/bus/types';

/** Окно скорости набора, мс. */
const RATE_WINDOW_MS = 2000;

/** Максимум шкалы скорости, клавиш/с: быстрее человек реально не печатает. */
const MAX_KEYS_PER_SECOND = 10;

/** Создать адаптер клавиатуры. Источник при создании не активен. */
export const createKeysAdapter = (options?: { readonly sourceId?: string }): InputAdapter => {
  const sourceId = options?.sourceId ?? 'keys';

  const capabilities: readonly Capability[] = [
    { channel: 'keys.key', label: 'Клавиша', kind: 'trigger' },
    { channel: 'keys.rate', label: 'Скорость набора', kind: 'axis', range: { min: 0, max: 1 } },
  ];

  let context: AdapterContext | null = null;
  /** Моменты нажатий окна: мс аудио-часов. */
  let keyTimesMs: number[] = [];

  const onKeyDown = (event: KeyboardEvent): void => {
    const ctx = context;
    if (ctx === null) return;
    if (event.repeat) return;

    const nowMs = ctx.nowMs();
    keyTimesMs = [...keyTimesMs, nowMs].filter((t) => t > nowMs - RATE_WINDOW_MS);

    ctx.emit({
      kind: 'trigger',
      source: sourceId,
      channel: 'keys.key',
      tsMs: nowMs,
      strength: 1,
      label: event.code,
    });

    const rate = keyTimesMs.length / (RATE_WINDOW_MS / 1000);
    ctx.emit({
      kind: 'axis',
      source: sourceId,
      channel: 'keys.rate',
      value: Math.min(rate / MAX_KEYS_PER_SECOND, 1),
      tsMs: nowMs,
      confidence: 1,
    });
  };

  return {
    id: sourceId,
    title: 'Клавиатура',
    capabilities,

    start: (ctx: AdapterContext): void => {
      context = ctx;
      keyTimesMs = [];
      const target = globalThis.window;
      if (target === undefined) {
        ctx.log('Клавиатура: окна нет — источник выключен');
        return;
      }
      target.addEventListener('keydown', onKeyDown);
    },

    stop: (): void => {
      const target = globalThis.window;
      if (target !== undefined) {
        target.removeEventListener('keydown', onKeyDown);
      }
      context = null;
      keyTimesMs = [];
    },
  };
};
