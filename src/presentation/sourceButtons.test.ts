import { afterEach, describe, expect, it, vi } from 'vitest';

import { createSourceButtons } from '~/presentation/sourceButtons';
import { sourceButtonLabel } from '~/presentation/sourceButtons';

describe('кнопки источников', () => {
  it('подпись: выключено → «Включить», включено → «Выключить»', () => {
    expect(sourceButtonLabel('Камера', false)).toBe('Включить: Камера');
    expect(sourceButtonLabel('Камера', true)).toBe('Выключить: Камера');
  });
});


describe('createSourceButtons — порядок запуска', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const makeEnv = () => {
    const order: string[] = [];
    const buttons: Record<string, { title: string; click: () => void }> = {};
    const makeButton = (id: string) => {
      const listeners: (() => void)[] = [];
      const node = {
        className: '',
        type: '',
        title: '',
        innerHTML: '',
        classList: { add: () => undefined, toggle: () => undefined },
        setAttribute: () => undefined,
        addEventListener: (_type: string, fn: () => void) => {
          listeners.push(fn);
        },
      };
      buttons[id] = {
        title: '',
        click: () => listeners[0]?.(),
      };
      return node;
    };
    vi.stubGlobal('document', {
      createElement: (tag: string) => (tag === 'button' ? makeButton(`b${Object.keys(buttons).length}`) : { className: 'sources', append: () => undefined, replaceChildren: () => undefined }),
    });

    const session = {
      state: () => ({ sources: new Map<string, boolean>() }),
      startSource: async () => {
        order.push('startSource');
      },
      stopSource: () => {
        order.push('stopSource');
      },
      subscribe: () => () => undefined,
    };
    const adapter = {
      id: 'camera',
      title: 'Камера',
      capabilities: [],
      autoStart: false,
      start: async () => undefined,
      stop: () => undefined,
    };
    const registry = { adapters: [adapter] } as unknown as Parameters<typeof createSourceButtons>[0]['registry'];

    createSourceButtons({
      session: session as unknown as Parameters<typeof createSourceButtons>[0]['session'],
      registry,
      onStart: () => {
        order.push('onStart');
      },
    });

    const camera = Object.values(buttons)[0];
    if (camera === undefined) throw new Error('кнопка камеры не создана');
    return { order, camera };
  };

  it('звук будится ДО запуска источника', () => {
    const { order, camera } = makeEnv();
    camera.click();
    expect(order).toEqual(['onStart', 'startSource']);
  });

  it('клик — ровно один запуск: двойной обработчик ломал камеру', () => {
    const { order, camera } = makeEnv();
    camera.click();
    expect(order.filter((step) => step === 'startSource')).toHaveLength(1);
  });
});
