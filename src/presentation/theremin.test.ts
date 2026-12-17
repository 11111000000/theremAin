import { afterEach, describe, expect, it, vi } from 'vitest';

import { defaultTransform } from '~/domain/binding/types';
import {
  celloBindings,
  celloHints,
  createCelloPanel,
  mergeCelloBindings,
} from '~/presentation/theremin';

describe('смычок: привязки', () => {
  it('левая рука — высота и вибрато, правая — громкость от сжатия', () => {
    const bindings = celloBindings();
    expect(bindings.map((binding) => [binding.channel, binding.target])).toEqual([
      ['left.height', 'voice.pitch'],
      ['right.openness', 'voice.level'],
      ['right.bowSpeed', 'voice.level'],
      ['right.openness', 'tone.cutoff'],
      ['left.vibratoDepth', 'voice.vibratoDepth'],
      ['right.vibratoDepth', 'voice.vibratoDepth'],
      ['left.vibratoRate', 'voice.vibratoRate'],
      ['right.vibratoRate', 'voice.vibratoRate'],
    ]);
    expect(bindings.every((binding) => binding.source === 'camera')).toBe(true);
    // Кулак = громче: инверсия раскрытости — в самой привязке.
    expect(bindings.find((binding) => binding.target === 'voice.level')?.transform.invert).toBe(true);
    // Сила игры — кривая: слабое сжатие звучит мягко, кулак — решительно.
    expect(bindings.find((binding) => binding.channel === 'right.openness' && binding.target === 'voice.level')?.transform.curve).toBe('exp');
  });

  it('высота без мёртвой зоны, у сжатия мёртвая зона от дрожи трекинга', () => {
    const bindings = celloBindings();
    expect(bindings.find((binding) => binding.target === 'voice.pitch')?.transform.deadzone).toBe(0);
    expect(bindings.find((binding) => binding.target === 'voice.level')?.transform.deadzone).toBeGreaterThan(0);
  });

  it('подмешивание убирает чужие голосовые привязки и сохраняет остальные', () => {
    const prev = [
      { id: 'a', source: 'mic', channel: 'mic.pitchFast', target: 'voice.pitch', transform: defaultTransform, enabled: true, priority: 10 },
      { id: 'b', source: 'mic', channel: 'mic.level', target: 'voice.level', transform: defaultTransform, enabled: true, priority: 5 },
      { id: 'c', source: 'test', channel: 'test.hit', target: 'percussion.hit', transform: defaultTransform, enabled: true, priority: 5 },
    ];
    const merged = mergeCelloBindings(prev);

    expect(merged.some((binding) => binding.id === 'c')).toBe(true);
    expect(merged.every((binding) => binding.id !== 'a' && binding.id !== 'b')).toBe(true);
    expect(merged.filter((binding) => binding.id.startsWith('cello.'))).toHaveLength(8);
  });

  it('подсказки объясняют роли рук', () => {
    const hints = celloHints().join(' ');
    expect(hints).toContain('сжал кулак');
    expect(hints).toContain('громче');
    expect(hints).toContain('высота');
  });
});

describe('смычок: кнопка будит звук', () => {
  type ClickListener = () => void;

  const makeDom = (): {
    readonly click: () => void;
    readonly documentStub: { createElement: (tag: string) => unknown };
  } => {
    const listeners: ClickListener[] = [];
    const button = {
      className: '',
      type: '',
      textContent: '',
      title: '',
      innerHTML: '',
      classList: { toggle: () => undefined, add: () => undefined, remove: () => undefined },
      setAttribute: () => undefined,
      addEventListener: (_type: string, fn: ClickListener) => {
        listeners.push(fn);
      },
    };
    const node = (): unknown => ({
      className: '',
      textContent: '',
      replaceChildren: () => undefined,
      append: () => undefined,
    });
    return {
      click: () => listeners.at(-1)?.(),
      documentStub: {
        createElement: (tag: string) => (tag === 'button' ? button : node()),
      },
    };
  };

  const makeSession = (order: string[]) => ({
    bindings: () => [{
      id: 'mic',
      source: 'mic',
      channel: 'mic.pitchFast',
      target: 'voice.pitch',
      transform: defaultTransform,
      enabled: true,
      priority: 10,
    }],
    setBindings: () => {
      order.push('setBindings');
    },
    state: () => ({ sources: new Map<string, boolean>() }),
    startSource: async () => {
      order.push('startSource');
    },
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('звук просыпается раньше привязок и камеры', async () => {
    const dom = makeDom();
    vi.stubGlobal('document', dom.documentStub);
    const order: string[] = [];
    const panel = createCelloPanel({
      session: makeSession(order),
      port: { applyParam: () => order.push('applyParam') },
      onStart: async () => {
        order.push('onStart');
      },
    });

    dom.click();
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    // Порядок относительный: звук → параметры (глайд, вибрато, сушка эха)
    // → привязки. Абсолютное число applyParam не фиксируем.
    expect(order[0]).toBe('onStart');
    expect(order.indexOf('setBindings')).toBeGreaterThan(order.lastIndexOf('applyParam'));
    panel.destroy();
  });

  it('глайд смычка ставится при активации', async () => {
    const dom = makeDom();
    vi.stubGlobal('document', dom.documentStub);
    const applied: Record<string, number> = {};
    const panel = createCelloPanel({
      session: makeSession([]),
      port: { applyParam: (id, value) => { applied[id] = value; } },
    });

    dom.click();
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    expect(applied['voice.glide']).toBeGreaterThan(0);
    panel.destroy();
  });
});
