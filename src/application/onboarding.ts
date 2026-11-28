/**
 * Онбординг: «показывали ли новичку инструкцию».
 *
 * Хранение — localStorage: presentation не должна знать про хранение, а
 * домену оно запрещено линтером. Отказ хранилища (приватный режим) —
 * инструкция просто покажется ещё раз: не ошибка.
 */

const KEY = 'theremain.onboarded.v1';

export const loadOnboarded = (): boolean => {
  try {
    return globalThis.localStorage?.getItem(KEY) === '1';
  } catch {
    return false;
  }
};

export const saveOnboarded = (): void => {
  try {
    globalThis.localStorage?.setItem(KEY, '1');
  } catch {
    /* хранилище недоступно: инструкция покажется снова */
  }
};
