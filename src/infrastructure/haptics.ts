/**
 * Виброотклик: тактильное подтверждение удара (M6).
 *
 * Это ВЫХОД, а не источник: короткий пульс на каждый перкуссионный удар.
 * Работает на Android Chrome; iOS Safari vibrate не даёт — отсутствие API
 * не ошибка, а норма (как и отсутствие самой камеры).
 */

/** Минимальная длительность пульса, мс: короче — пальцу не слышно. */
const PULSE_MIN_MS = 8;

/** Длительность пульса на полной силе, мс. */
const PULSE_MAX_MS = 25;

/** Пульс на удар. */
export const pulseHaptic = (strength: number): void => {
  // Стандарт допускает массив паттернов, но одиночное число — тоже валидный
  // вызов; сужаем до числа, потому что пульс один.
  const vibrate = globalThis.navigator?.vibrate as ((pattern: number) => boolean) | undefined;
  if (typeof vibrate !== 'function') return;
  const level = Number.isFinite(strength) ? Math.min(Math.max(strength, 0), 1) : 0;
  vibrate.call(globalThis.navigator, Math.round(PULSE_MIN_MS + level * (PULSE_MAX_MS - PULSE_MIN_MS)));
};
