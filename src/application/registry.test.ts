import { describe, expect, it } from 'vitest';

import { createRegistry } from '~/application/registry';

/**
 * Реестр виолончели: камера — единственный источник, руки — инструмент.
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
  readonly invert: boolean;
  readonly curve: string;
  readonly gain: number;
}[] = [
  { channel: 'left.height', target: 'voice.pitch', priority: 30, deadzone: 0, invert: true, curve: 'linear', gain: 1 },
  { channel: 'right.openness', target: 'voice.level', priority: 30, deadzone: 0.02, invert: true, curve: 'exp', gain: 1 },
  { channel: 'right.bowSpeed', target: 'voice.level', priority: 30, deadzone: 0.02, invert: false, curve: 'linear', gain: 0.6 },
  { channel: 'right.openness', target: 'tone.cutoff', priority: 5, deadzone: 0.02, invert: true, curve: 'exp', gain: 0.55 },
  { channel: 'left.vibratoDepth', target: 'voice.vibratoDepth', priority: 30, deadzone: 0, invert: false, curve: 'linear', gain: 0.7 },
  { channel: 'right.vibratoDepth', target: 'voice.vibratoDepth', priority: 30, deadzone: 0, invert: false, curve: 'linear', gain: 0.4 },
  { channel: 'left.vibratoRate', target: 'voice.vibratoRate', priority: 30, deadzone: 0, invert: false, curve: 'linear', gain: 1 },
  { channel: 'right.vibratoRate', target: 'voice.vibratoRate', priority: 5, deadzone: 0, invert: false, curve: 'linear', gain: 1 },
];

describe('реестр виолончели', () => {
  it('камера — единственный источник по умолчанию', () => {
    const registry = createRegistry();
    expect(registry.adapters.map((adapter) => adapter.id)).toEqual(['camera']);
    // Ручной источник: старт только по кнопке виолончели.
    expect(registry.adapters[0]?.autoStart).toBe(false);
  });

  it('собирает каналы рук и лица', () => {
    const registry = createRegistry();
    const channels = registry.capabilities.map((capability) => capability.channel);
    expect(channels).toContain('right.height');
    expect(channels).toContain('right.x');
    expect(channels).toContain('left.height');
    expect(channels).toContain('right.bowSpeed');
    expect(channels).toContain('left.vibratoDepth');
    expect(channels).toContain('left.vibratoRate');
    expect(channels).toContain('left.depth');
    expect(channels).toContain('right.pinch');
    expect(channels).toContain('face.tilt');
    // Свиста больше нет: канал микрофона не объявлен.
    expect(channels).not.toContain('mic.pitch');
  });

  it('привязки по умолчанию — виолончель', () => {
    const registry = createRegistry();
    const actual = registry.bindings.map((binding) => ({
      channel: binding.channel,
      target: binding.target,
      priority: binding.priority,
      deadzone: binding.transform.deadzone,
      invert: binding.transform.invert,
      curve: binding.transform.curve,
      gain: binding.transform.gain,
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

  it('щипок правой руки не бьёт в перкуссию в смычковом режиме', () => {
    const registry = createRegistry();
    const action = registry.actionBindings[0];
    expect(action).toMatchObject({
      source: 'camera',
      channel: 'right.pinch',
      action: 'percussion.hit',
      enabled: false,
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
    expect(registry.axisRange('right.bowSpeed')).toEqual({ min: 0, max: 1 });
    expect(registry.axisRange('left.vibratoRate')).toEqual({ min: 0, max: 12 });
  });

  it('axisRange отдаёт undefined для неизвестного канала', () => {
    const registry = createRegistry();
    expect(registry.axisRange('mic.nowhere')).toBeUndefined();
  });

  it('у каналов виолончели нет MIDI-шкалы: индикатор берёт ноту из голоса', () => {
    const registry = createRegistry();
    expect(registry.axisScale('right.height')).toBeUndefined();
    expect(registry.axisScale('left.height')).toBeUndefined();
  });

  it('каждый новый вызов даёт свой набор адаптеров', () => {
    const first = createRegistry();
    const second = createRegistry();
    expect(first.adapters[0]).not.toBe(second.adapters[0]);
    expect(first.bindings).toEqual(second.bindings);
  });
});
