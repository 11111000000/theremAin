import { describe, expect, it } from 'vitest';

import { createRegistry } from '~/application/registry';

/**
 * Реестр терм-вокса: камера — единственный источник, руки — инструмент.
 *
 * Список привязок зафиксирован текстом: молча пропавший id или переставленная
 * пара «канал → параметр» — это не «другая настройка», а испорченный
 * инструмент, и заметить это можно только по звуку.
 */
const EXPECTED_BINDINGS: readonly {
  readonly channel: string;
  readonly target: string;
  readonly priority: number;
  readonly deadzone: number;
}[] = [
  { channel: 'right.height', target: 'voice.pitch', priority: 30, deadzone: 0 },
  { channel: 'left.depth', target: 'voice.level', priority: 30, deadzone: 0.05 },
  { channel: 'left.openness', target: 'tone.cutoff', priority: 5, deadzone: 0.05 },
];

describe('реестр терм-вокса', () => {
  it('камера — единственный источник по умолчанию', () => {
    const registry = createRegistry();
    expect(registry.adapters.map((adapter) => adapter.id)).toEqual(['camera']);
    // Ручной источник: старт только по кнопке терменвокса.
    expect(registry.adapters[0]?.autoStart).toBe(false);
  });

  it('собирает каналы рук и лица', () => {
    const registry = createRegistry();
    const channels = registry.capabilities.map((capability) => capability.channel);
    expect(channels).toContain('right.height');
    expect(channels).toContain('right.x');
    expect(channels).toContain('left.depth');
    expect(channels).toContain('right.pinch');
    expect(channels).toContain('face.tilt');
    // Свиста больше нет: канал микрофона не объявлен.
    expect(channels).not.toContain('mic.pitch');
  });

  it('привязки по умолчанию — терменвокс', () => {
    const registry = createRegistry();
    const actual = registry.bindings.map((binding) => ({
      channel: binding.channel,
      target: binding.target,
      priority: binding.priority,
      deadzone: binding.transform.deadzone,
    }));
    expect(actual).toEqual(EXPECTED_BINDINGS);
  });

  it('все привязки включены и принадлежат камере', () => {
    const registry = createRegistry();
    for (const binding of registry.bindings) {
      expect(binding.enabled, binding.id).toBe(true);
      expect(binding.source, binding.id).toBe('camera');
    }
  });

  it('щипок правой руки бьёт в перкуссию', () => {
    const registry = createRegistry();
    const action = registry.actionBindings[0];
    expect(action).toMatchObject({
      source: 'camera',
      channel: 'right.pinch',
      action: 'percussion.hit',
      enabled: true,
    });
  });

  it('у привязки высоты мёртвая зона ровно ноль', () => {
    const registry = createRegistry();
    const pitch = registry.bindings.find((binding) => binding.target === 'voice.pitch');
    expect(pitch).toBeDefined();
    expect(pitch?.transform.deadzone).toBe(0);
  });

  it('идентификаторы привязок уникальны', () => {
    const registry = createRegistry();
    const ids = registry.bindings.map((binding) => binding.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('axisRange отдаёт объявленный диапазон канала', () => {
    const registry = createRegistry();
    expect(registry.axisRange('right.height')).toEqual({ min: 0, max: 1 });
    expect(registry.axisRange('right.height')).toBeTypeOf('object');
  });

  it('axisRange отдаёт undefined для неизвестного канала', () => {
    const registry = createRegistry();
    expect(registry.axisRange('mic.nowhere')).toBeUndefined();
  });

  it('у каналов терм-вокса нет MIDI-шкалы: индикатор берёт ноту из голоса', () => {
    const registry = createRegistry();
    expect(registry.axisScale('right.height')).toBeUndefined();
    expect(registry.axisScale('left.depth')).toBeUndefined();
  });

  it('каждый новый вызов даёт свой набор адаптеров', () => {
    const first = createRegistry();
    const second = createRegistry();
    expect(first.adapters[0]).not.toBe(second.adapters[0]);
    expect(first.bindings).toEqual(second.bindings);
  });
});
