import { describe, expect, it, vi } from 'vitest';

import { createStore } from '~/presentation/store';

describe('стор', () => {
  it('отдаёт начальное значение', () => {
    const store = createStore(1);
    expect(store.get()).toBe(1);
  });

  it('новое значение видно в get', () => {
    const store = createStore(1);
    store.set(2);
    expect(store.get()).toBe(2);
  });

  it('подписчика зовут только при фактическом изменении', () => {
    const store = createStore(1);
    const listener = vi.fn();
    store.subscribe(listener);

    store.set(1);
    expect(listener).not.toHaveBeenCalled();

    store.set(2);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(2);
  });

  it('отписка отключает подписчика', () => {
    const store = createStore(1);
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);

    unsubscribe();
    store.set(2);
    expect(listener).not.toHaveBeenCalled();
  });

  it('несколько подписчиков получают значение', () => {
    const store = createStore('a');
    const first = vi.fn();
    const second = vi.fn();
    store.subscribe(first);
    store.subscribe(second);

    store.set('b');
    expect(first).toHaveBeenCalledWith('b');
    expect(second).toHaveBeenCalledWith('b');
  });

  it('NaN не равен NaN, но стор не перерисовывается зря', () => {
    const store = createStore(Number.NaN);
    const listener = vi.fn();
    store.subscribe(listener);

    store.set(Number.NaN);
    expect(listener).not.toHaveBeenCalled();
  });
});
