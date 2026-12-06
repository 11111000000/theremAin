import { describe, expect, it } from 'vitest';

import { createRegistry } from '~/application/registry';
import { defaultTransform } from '~/domain/binding/types';
import { hzToMidi } from '~/domain/audio/noteMath';
import { DEFAULT_PITCH_TUNE } from '~/domain/audio/pitchTracker';

/**
 * Ожидаемые привязки по умолчанию.
 *
 * Список зафиксирован текстом: молча пропавший id параметра или переставленная
 * пара «канал → параметр» — это не «другая настройка», а испорченный
 * инструмент, и заметить это можно только по звуку.
 */
const EXPECTED_BINDINGS: readonly {
  readonly channel: string;
  readonly target: string;
  readonly priority: number;
  readonly deadzone: number;
}[] = [
  { channel: 'mic.pitchFast', target: 'voice.pitch', priority: 10, deadzone: 0 },
  { channel: 'mic.level', target: 'voice.level', priority: 5, deadzone: 0.05 },
  { channel: 'mic.breath', target: 'voice.level', priority: 5, deadzone: 0.05 },
  { channel: 'mic.centroid', target: 'tone.cutoff', priority: 5, deadzone: 0.05 },
  { channel: 'mic.breath', target: 'voice.noise', priority: 5, deadzone: 0.05 },
  { channel: 'mic.vibrato', target: 'voice.vibratoDepth', priority: 5, deadzone: 0.05 },
  { channel: 'mic.vibratoRate', target: 'voice.vibratoRate', priority: 5, deadzone: 0.05 },
  { channel: 'right.height', target: 'voice.pitch', priority: 30, deadzone: 0 },
  { channel: 'left.depth', target: 'voice.level', priority: 30, deadzone: 0.05 },
  { channel: 'left.openness', target: 'tone.cutoff', priority: 5, deadzone: 0.05 },
];

describe('реестр адаптеров и привязок', () => {
  it('объявляет источники по умолчанию: микрофон, касание, клавиатура, движение', () => {
    const registry = createRegistry();
    expect(registry.adapters.map((adapter) => adapter.id)).toEqual([
      'mic',
      'pointer',
      'keys',
      'motion',
      'camera',
      'pad',
      'midi',
      'light',
    ]);
  });

  it('собирает каналы всех адаптеров в один список', () => {
    const registry = createRegistry();
    const channels = registry.capabilities.map((capability) => capability.channel);
    expect(channels).toContain('mic.level');
    expect(channels).toContain('mic.note');
    expect(channels).toContain('mic.hit');
    expect(channels).toContain('pointer.x');
    expect(channels).toContain('keys.key');
    expect(channels).toContain('motion.tilt');
    expect(channels).toContain('right.height');
    expect(channels).toContain('left.depth');
    expect(channels).toContain('right.pinch');
    expect(channels).toContain('light.level');
    expect(channels).toContain('light.proximity');
  });

  it('привязки по умолчанию совпадают с ожидаемыми', () => {
    const registry = createRegistry();
    const actual = registry.bindings.map((binding) => ({
      channel: binding.channel,
      target: binding.target,
      priority: binding.priority,
      deadzone: binding.transform.deadzone,
    }));
    expect(actual).toEqual(EXPECTED_BINDINGS);
  });

  it('все привязки включены; ручные — камере, свистовые — микрофону', () => {
    const registry = createRegistry();
    for (const binding of registry.bindings) {
      expect(binding.enabled, binding.id).toBe(true);
      const expectedSource = binding.channel.startsWith('right.') || binding.channel.startsWith('left.')
        ? 'camera'
        : 'mic';
      expect(binding.source, binding.id).toBe(expectedSource);
    }
  });

  it('у привязки высоты мёртвая зона ровно ноль', () => {
    const registry = createRegistry();
    const pitch = registry.bindings.find((binding) => binding.target === 'voice.pitch');
    expect(pitch).toBeDefined();
    expect(pitch?.transform.deadzone).toBe(0);
    expect(pitch?.transform).toMatchObject({
      invert: false,
      curve: 'linear',
      gain: 1,
      clamp: true,
    });
  });

  it('остальные привязки используют трансформацию по умолчанию', () => {
    const registry = createRegistry();
    for (const binding of registry.bindings) {
      if (binding.target === 'voice.pitch') continue;
      expect(binding.transform, binding.id).toEqual(defaultTransform);
    }
  });

  it('идентификаторы привязок уникальны', () => {
    const registry = createRegistry();
    const ids = registry.bindings.map((binding) => binding.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('axisRange отдаёт объявленный диапазон канала', () => {
    const registry = createRegistry();
    expect(registry.axisRange('mic.level')).toEqual({ min: 0, max: 1 });
  });

  it('axisRange отдаёт undefined для неизвестного канала', () => {
    const registry = createRegistry();
    expect(registry.axisRange('mic.nowhere')).toBeUndefined();
  });

  it('axisRange отдаёт undefined для канала без диапазона', () => {
    const registry = createRegistry();
    // Удар — дискретное событие, у него нет непрерывной шкалы.
    expect(registry.axisRange('mic.hit')).toBeUndefined();
  });

  it('шкала оси высоты объявлена каналом микрофона', () => {
    const registry = createRegistry();
    const scale = registry.axisScale('mic.pitch');
    expect(scale?.kind).toBe('midi');
    // Границы шкалы — те же, что у диапазона трекера: 150…2500 Гц.
    expect(scale?.min).toBeCloseTo(69 + 12 * Math.log2(150 / 440), 9);
    expect(scale?.max).toBeCloseTo(69 + 12 * Math.log2(2500 / 440), 9);
  });

  it('у быстрой высоты нет шкалы: индикатор смотрит на сглаженную', () => {
    const registry = createRegistry();
    expect(registry.axisScale('mic.pitchFast')).toBeUndefined();
  });

  it('axisScale отдаёт undefined для канала без шкалы', () => {
    const registry = createRegistry();
    // Уровень: там ноль — это тишина, а не нижняя нота.
    expect(registry.axisScale('mic.level')).toBeUndefined();
  });

  it('каждый новый вызов даёт свой набор адаптеров', () => {
    const first = createRegistry();
    const second = createRegistry();
    expect(first.adapters[0]).not.toBe(second.adapters[0]);
    expect(first.bindings).toEqual(second.bindings);
  });

  it('калиброванный диапазон сужает шкалу оси микрофона', () => {
    const registry = createRegistry({ pitchRange: { minHz: 180, maxHz: 760 } });
    const scale = registry.axisScale('mic.pitch');
    expect(scale?.kind).toBe('midi');
    if (scale?.kind !== 'midi') return;
    expect(scale.min).toBeCloseTo(hzToMidi(180), 6);
    expect(scale.max).toBeCloseTo(hzToMidi(760), 6);
  });

  it('без калибровки шкала остаётся штатной', () => {
    const registry = createRegistry();
    const scale = registry.axisScale('mic.pitch');
    expect(scale?.min).toBeCloseTo(hzToMidi(DEFAULT_PITCH_TUNE.minHz), 6);
    expect(scale?.max).toBeCloseTo(hzToMidi(DEFAULT_PITCH_TUNE.maxHz), 6);
  });
});
