import { describe, expect, it } from 'vitest';

import { createRegistry } from '~/application/registry';
import { bindingsEditorView } from '~/presentation/bindings';
import { createDefaultParamBank } from '~/domain/params/bank';
import { defaultTransform } from '~/domain/binding/types';
import type { Binding } from '~/domain/binding/types';

const binding = (channel: string, target: string, enabled = true): Binding => ({
  id: `${channel}->${target}`,
  source: channel.split('.')[0] ?? '',
  channel,
  target,
  transform: { ...defaultTransform },
  enabled,
  priority: 5,
});

describe('представление редактора привязок', () => {
  const registry = createRegistry();
  const params = createDefaultParamBank();

  it('собирает каналы всех источников и параметры банка', () => {
    const view = bindingsEditorView({ registry, params, bindings: [], actionBindings: [] });

    const channelNames = view.channels.map((channel) => channel.channel);
    expect(channelNames).toContain('right.height');
    expect(channelNames).toContain('left.depth');
    expect(channelNames).toContain('right.pinch');
    expect(channelNames).toContain('face.tilt');

    const paramIds = view.params.map((param) => param.id);
    expect(paramIds).toContain('voice.pitch');
    expect(paramIds).toContain('mix.percussion');
  });

  it('оси и триггеры различимы по kind', () => {
    const view = bindingsEditorView({ registry, params, bindings: [], actionBindings: [] });
    expect(view.channels.find((channel) => channel.channel === 'right.pinch')?.kind).toBe('trigger');
    expect(view.channels.find((channel) => channel.channel === 'right.height')?.kind).toBe('axis');
  });

  it('строки привязок повторяют их состояние', () => {
    const view = bindingsEditorView({
      registry,
      params,
      bindings: [binding('mic.level', 'voice.level', false), binding('pointer.x', 'space.pan')],
      actionBindings: [],
    });

    expect(view.bindingRows).toEqual([
      { id: 'mic.level->voice.level', channel: 'mic.level', target: 'voice.level', enabled: false },
      { id: 'pointer.x->space.pan', channel: 'pointer.x', target: 'space.pan', enabled: true },
    ]);
  });

  it('строки действий повторяют их состояние', () => {
    const view = bindingsEditorView({
      registry,
      params,
      bindings: [],
      actionBindings: [{
        id: 'mic.mic.hit=>percussion.hit',
        source: 'mic',
        channel: 'mic.hit',
        action: 'percussion.hit',
        enabled: true,
        priority: 10,
      }],
    });

    expect(view.actionRows).toEqual([
      { id: 'mic.mic.hit=>percussion.hit', channel: 'mic.hit', action: 'percussion.hit', enabled: true },
    ]);
  });
});
