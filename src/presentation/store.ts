/**
 * Минимальный реактивный стор.
 *
 * Реактивность в проекте нужна ровно в одном месте: интерфейс должен уметь
 * перерисоваться, когда состояние изменилось. Фреймворка ради одной задачи
 * подключать не хочется, поэтому стор — это сорок строк: значение, подписчики
 * и правило «сообщать только об изменениях».
 *
 * Правило «только об изменениях» — не оптимизация, а корректность: лишняя
 * перерисовка на каждый кадр микрофона (30 Гц) съедала бы кадры браузера,
 * а интерфейс, который перерисовывается без изменения, мигает.
 */

export type Store<T> = {
  readonly get: () => T;
  readonly set: (next: T) => void;
  readonly subscribe: (listener: (value: T) => void) => () => void;
};

/**
 * Создать стор.
 *
 * @param initial начальное значение
 */
export const createStore = <T>(initial: T): Store<T> => {
  let value = initial;
  const listeners = new Set<(value: T) => void>();

  const set = (next: T): void => {
    // `Object.is` вместо `===`: для NaN разные значения должны считаться
    // разными, а для одинаковых ссылок — одинаковыми.
    if (Object.is(next, value)) return;
    value = next;
    // Копия набора: подписчик может отписаться прямо во время уведомления.
    for (const listener of [...listeners]) listener(value);
  };

  const subscribe = (listener: (value: T) => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  return {
    get: () => value,
    set,
    subscribe,
  };
};
