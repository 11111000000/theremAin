import { describe, expect, it } from 'vitest';

import { defaultTransform } from '~/domain/binding/types';
import { mergeThereminBindings, thereminBindings, thereminView } from '~/presentation/theremin';

describe('терменвокс: привязки', () => {
  it('классические роли: правая X — высота, левая близость — громкость', () => {
    const bindings = thereminBindings();
    expect(bindings.map((binding) => [binding.channel, binding.target])).toEqual([
      ['right.x', 'voice.pitch'],
      ['right.height', 'voice.vibratoDepth'],
      ['left.depth', 'voice.level'],
      ['left.openness', 'tone.cutoff'],
    ]);
    expect(bindings.every((binding) => binding.source === 'camera')).toBe(true);
    expect(bindings.every((binding) => binding.priority === 30 || binding.priority === 20 || binding.priority === 15)).toBe(true);
  });

  it('высота инвертирована: правее руки (X меньше в селфи) — выше нота', () => {
    const pitch = thereminBindings().find((binding) => binding.target === 'voice.pitch');
    expect(pitch?.transform.invert).toBe(true);
    expect(pitch?.transform.deadzone).toBe(0);
    expect(pitch?.transform).not.toEqual(defaultTransform);
  });

  it('подмешивание убирает чужие привязки голоса и сохраняет остальные', () => {
    const prev = [
      { id: 'a', source: 'mic', channel: 'mic.pitchFast', target: 'voice.pitch', transform: defaultTransform, enabled: true, priority: 10 },
      { id: 'b', source: 'mic', channel: 'mic.level', target: 'voice.level', transform: defaultTransform, enabled: true, priority: 5 },
      { id: 'c', source: 'test', channel: 'test.hit', target: 'percussion.hit', transform: defaultTransform, enabled: true, priority: 5 },
    ];
    const merged = mergeThereminBindings(prev);

    // Чужие голосовые убраны, небоевая привязка ритма осталась, терменвокс добавлен.
    expect(merged.some((binding) => binding.id === 'c')).toBe(true);
    expect(merged.every((binding) => binding.id !== 'a' && binding.id !== 'b')).toBe(true);
    expect(merged.filter((binding) => binding.id.startsWith('theremin.'))).toHaveLength(4);
  });
});

describe('терменвокс: представление', () => {
  it('кнопка и подсказки соответствуют состоянию', () => {
    expect(thereminView(false).buttonText).toBe('Включить терменвокс');
    expect(thereminView(true).buttonText).toBe('Выключить терменвокс');
    const view = thereminView(true);
    expect(view.hints.some((hint) => hint.includes('высота'))).toBe(true);
    expect(view.hints.some((hint) => hint.includes('громче'))).toBe(true);
  });
});
