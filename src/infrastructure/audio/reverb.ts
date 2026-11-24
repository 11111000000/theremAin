/**
 * Импульсная характеристика реверба: синтезированный шум с затуханием.
 *
 * Почему синтез, а не запись
 * --------------------------
 * Готовая запись концертного зала весит мегабайты и звучит чужеродно: у неё
 * своя акустика, и инструмент в ней «плавает». Синтезированный импульс
 * даёт ровно ту реверберацию, которую просит параметр «накал», и стоит
 * ноль байт на диске.
 *
 * Форма
 * -----
 * Шум с экспоненциальным затуханием (docs/POSTANOVKA.md §9.1): амплитуда
 * падает как `exp(-decay · t)`, где `t` — нормированное время импульса.
 * Показатель `decay` — это «сколько эхо живёт»: 3 означает, что к концу
 * импульса остаётся около 5 % начальной амплитуды.
 *
 * Почему два канала
 * ------------------
 * У реверба есть ширина: комната звучит шире источника. Одинаковые каналы
 * схлопывают звук в точку, а разные — оставляют стерео-картину.
 */

/** Длительность импульса по умолчанию, с. */
export const DEFAULT_IMPULSE_SECONDS = 1.6;

/** Показатель экспоненциального затухания по умолчанию. */
export const DEFAULT_IMPULSE_DECAY = 3;

/** Число каналов импульса: реверб должен быть шире источника. */
const IMPULSE_CHANNELS = 2;

/**
 * Собрать импульсную характеристику для свёртки.
 *
 * @param ctx     звуковой контекст (из него берётся частота дискретизации)
 * @param seconds длина импульса, с
 * @param decay   показатель экспоненциального затухания
 */
export const createImpulseResponse = (
  ctx: AudioContext,
  seconds: number = DEFAULT_IMPULSE_SECONDS,
  decay: number = DEFAULT_IMPULSE_DECAY,
): AudioBuffer => {
  const length = Math.max(1, Math.round(ctx.sampleRate * seconds));
  const buffer = ctx.createBuffer(IMPULSE_CHANNELS, length, ctx.sampleRate);
  const span = length > 1 ? length - 1 : 1;

  for (let channel = 0; channel < IMPULSE_CHANNELS; channel += 1) {
    const data = buffer.getChannelData(channel);
    for (let i = 0; i < length; i += 1) {
      // Шум в каждом канале свой: одинаковые каналы звучали бы как «призрак»
      // ровно посередине, а не как комната.
      const noise = Math.random() * 2 - 1;
      const envelope = Math.exp((-decay * i) / span);
      data[i] = noise * envelope;
    }
  }

  return buffer;
};
