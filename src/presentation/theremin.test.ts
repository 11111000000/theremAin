import { afterEach, describe, expect, it, vi } from 'vitest';

import { defaultTransform } from '~/domain/binding/types';
import {
  bindingsForMode,
  celloBindings,
  createTwoHandsPanel,
  mergeCelloBindings,
  mergeModeBindings,
  modeHints,
  thereminBindings,
  THEREMIN_GLIDE_S,
  THEREMIN_SPAN,
} from '~/presentation/theremin';

describe('виолончель: привязки', () => {
  it('левая рука — высота и вибрато, правая — смычок', () => {
    const bindings = celloBindings();
    expect(bindings.map((binding) => [binding.channel, binding.target])).toEqual([
      ['left.height', 'voice.pitch'],
      ['right.bowSpeed', 'voice.level'],
      ['right.bowSpeed', 'tone.cutoff'],
      ['right.bowSpeed', 'voice.noise'],
      ['left.vibratoDepth', 'voice.vibratoDepth'],
      ['left.vibratoRate', 'voice.vibratoRate'],
    ]);
    expect(bindings.every((binding) => binding.source === 'camera')).toBe(true);
  });

  it('высота без мёртвой зоны, смычок молчит в покое', () => {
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
    expect(merged.filter((binding) => binding.id.startsWith('cello.'))).toHaveLength(6);
  });
});

describe('термен: привязки', () => {
  it('правая влево-вправо — высота, левая ближе/дальше — громкость', () => {
    const bindings = thereminBindings();
    expect(bindings.map((binding) => [binding.channel, binding.target])).toEqual([
      ['right.x', 'voice.pitch'],
      ['left.depth', 'voice.level'],
      ['right.bowSpeed', 'tone.cutoff'],
      ['left.vibratoDepth', 'voice.vibratoDepth'],
      ['left.vibratoRate', 'voice.vibratoRate'],
    ]);
    expect(bindings.every((binding) => binding.source === 'camera')).toBe(true);
  });

  it('высота термена — окно в две октавы: сантиметр руки = ступень', () => {
    const pitch = thereminBindings().find((binding) => binding.target === 'voice.pitch');
    expect(pitch?.transform.span).toEqual(THEREMIN_SPAN);
    expect(THEREMIN_SPAN.max - THEREMIN_SPAN.min).toBe(24);
    expect(pitch?.transform.deadzone).toBe(0);
  });

  it('громкость — от близости левой руки к камере', () => {
    const level = thereminBindings().find((binding) => binding.target === 'voice.level');
    expect(level?.channel).toBe('left.depth');
    expect(level?.transform.deadzone).toBeGreaterThan(0);
  });

  it('подмешивание работает для обоих режимов', () => {
    const prev = [
      { id: 'a', source: 'mic', channel: 'mic.pitchFast', target: 'voice.pitch', transform: defaultTransform, enabled: true, priority: 10 },
    ];
    for (const mode of ['cello', 'theremin'] as const) {
      const merged = mergeModeBindings(prev, mode);
      expect(merged.every((binding) => binding.id !== 'a')).toBe(true);
      expect(merged.some((binding) => binding.id.startsWith(`${mode}.`))).toBe(true);
    }
  });

  it('привязки режима можно получить одним вызовом', () => {
    expect(bindingsForMode('cello')).toEqual(celloBindings());
    expect(bindingsForMode('theremin')).toEqual(thereminBindings());
  });

  it('подсказки режимов объясняют роли рук', () => {
    expect(modeHints('theremin').join(' ')).toContain('влево-вправо');
    expect(modeHints('theremin').join(' ')).toContain('громкость');
    expect(modeHints('cello').join(' ')).toContain('смычок');
  });
});

describe('панель режимов: кнопка будит звук', () => {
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
    const panel = createTwoHandsPanel({
      session: makeSession(order),
      port: { applyParam: () => order.push('applyParam') },
      onStart: async () => {
        order.push('onStart');
      },
    });

    dom.click();
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    expect(order.slice(0, 4)).toEqual([
      'onStart',
      'applyParam',
      'applyParam',
      'setBindings',
    ]);
    panel.destroy();
  });

  it('термен ставит короткий глайд: отклик мгновенный', async () => {
    const dom = makeDom();
    vi.stubGlobal('document', dom.documentStub);
    const applied: Record<string, number> = {};
    const panel = createTwoHandsPanel({
      session: makeSession([]),
      port: { applyParam: (id, value) => { applied[id] = value; } },
    });

    dom.click();
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    expect(applied['voice.glide']).toBe(THEREMIN_GLIDE_S);
    panel.destroy();
  });
});
