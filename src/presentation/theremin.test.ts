import { afterEach, describe, expect, it, vi } from 'vitest';

import { defaultTransform } from '~/domain/binding/types';
import { createThereminPanel, mergeThereminBindings, thereminBindings, thereminView } from '~/presentation/theremin';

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

describe('терменвокс: кнопка будит звук', () => {
  type ClickListener = () => void;

  /** DOM-заглушка: панель создаёт элементы, тест помнит кнопку. */
  const makeDom = (): {
    readonly click: () => void;
    readonly documentStub: { createElement: (tag: string) => unknown };
  } => {
    const listeners: ClickListener[] = [];
    const button = {
      className: '',
      type: '',
      textContent: '',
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

  const flushMicrotasks = async (): Promise<void> => {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('звук просыпается раньше привязок и камеры', async () => {
    const dom = makeDom();
    vi.stubGlobal('document', dom.documentStub);
    const order: string[] = [];
    const panel = createThereminPanel({
      session: makeSession(order),
      port: { applyParam: () => order.push('applyParam') },
      onStart: async () => {
        order.push('onStart');
      },
    });

    dom.click();
    await flushMicrotasks();

    // Движок обязан существовать ДО того, как привязки начнут крутить
    // параметры: иначе оси камеры уходят в несуществующий звук.
    expect(order[0]).toBe('onStart');
    expect(order.indexOf('setBindings')).toBeGreaterThan(order.indexOf('onStart'));
    expect(order.indexOf('startSource')).toBeGreaterThan(order.indexOf('onStart'));
    expect(panel.element).toBeDefined();
  });

  it('второй клик во время медленного старта не дублирует активацию', async () => {
    const dom = makeDom();
    vi.stubGlobal('document', dom.documentStub);
    let release: (() => void) | undefined;
    const calls: string[] = [];
    createThereminPanel({
      session: makeSession(calls),
      port: { applyParam: () => calls.push('applyParam') },
      onStart: () =>
        new Promise<void>((resolve) => {
          // Executor выполняется синхронно, но TS этого не видит —
          // поэтому явное сужение типа.
          release = resolve as () => void;
        }),
    });

    dom.click();
    dom.click(); // старт ещё идёт — клик должен быть проигнорирован
    (release as (() => void) | undefined)?.();
    await flushMicrotasks();

    expect(calls.filter((call) => call === 'setBindings')).toHaveLength(1);
  });

  it('выключение режима не будит звук повторно', async () => {
    const dom = makeDom();
    vi.stubGlobal('document', dom.documentStub);
    const order: string[] = [];
    createThereminPanel({
      session: makeSession(order),
      port: { applyParam: () => order.push('applyParam') },
      onStart: () => {
        order.push('onStart');
      },
    });

    dom.click();
    await flushMicrotasks();
    dom.click();

    expect(order.filter((call) => call === 'onStart')).toHaveLength(1);
  });
});
