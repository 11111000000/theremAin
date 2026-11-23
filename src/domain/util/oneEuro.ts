/**
 * Фильтр 1 € — сглаживание «человеческого» сигнала.
 *
 * Зачем он: обычный low-pass режет шум, но вместе с ним срезает и быстрые
 * движения (взмах ладони, скачок высоты). 1 € фильтр подстраивает частоту
 * среза под скорость изменения сигнала: когда сигнал почти неподвижен —
 * сглаживание сильное, когда летит — слабое.
 *
 * Источник идеи: wavecode, `docs/hand-gesture-control-design.md` §3.3
 * (в wavecode сам фильтр не реализован — это план на ~50 строк без
 * зависимости).
 *
 * Функции чистые: состояние возвращается наружу, время передаётся аргументом.
 */

/** Параметры фильтра. */
export type OneEuroConfig = {
  /** Частота среза в покое, Гц. Меньше — сильнее сглаживание. */
  readonly minCutoff: number;
  /** Насколько сильно скорость движения повышает частоту среза. */
  readonly beta: number;
  /** Частота среза для оценки производной, Гц. */
  readonly dCutoff: number;
};

/**
 * Умолчания — «человеческие» значения: заметно гасят дрожание микрофона
 * (1 Гц), но не съедают быстрые движения (beta 0.03 даёт подъём частоты
 * среза при скорости выше ~30 единиц/с).
 */
export const DEFAULT_ONE_EURO: OneEuroConfig = {
  minCutoff: 1.2,
  beta: 0.03,
  dCutoff: 1.0,
};

export type OneEuroState = {
  readonly hasPrev: boolean;
  readonly xPrev: number;
  readonly dxPrev: number;
  readonly xHatPrev: number;
  readonly dxHatPrev: number;
  readonly tPrev: number;
};

export const initialOneEuroState = (): OneEuroState => ({
  hasPrev: false,
  xPrev: 0,
  dxPrev: 0,
  xHatPrev: 0,
  dxHatPrev: 0,
  tPrev: 0,
});

/** Коэффициент однополюсного low-pass для заданной частоты среза. */
const alphaFor = (cutoff: number, dtSeconds: number): number => {
  if (dtSeconds <= 0) return 1;
  const tau = 1 / (2 * Math.PI * cutoff);
  return 1 / (1 + tau / dtSeconds);
};

/**
 * Один шаг фильтра.
 *
 * @param x      новое значение сигнала
 * @param tMs    время в мс (внешнее, не Date.now())
 * @param state  состояние с прошлого шага
 * @param config параметры фильтра
 */
export const filterOneEuro = (
  x: number,
  tMs: number,
  state: OneEuroState,
  config: OneEuroConfig = DEFAULT_ONE_EURO,
): { readonly value: number; readonly state: OneEuroState } => {
  if (!state.hasPrev) {
    return {
      value: x,
      state: {
        hasPrev: true,
        xPrev: x,
        dxPrev: 0,
        xHatPrev: x,
        dxHatPrev: 0,
        tPrev: tMs,
      },
    };
  }

  const dt = (tMs - state.tPrev) / 1000;
  if (dt <= 0) {
    // Два события с одинаковой меткой времени: производная не определена,
    // сигнал считаем неизменным.
    return { value: state.xHatPrev, state };
  }

  const dx = (x - state.xPrev) / dt;
  const aD = alphaFor(config.dCutoff, dt);
  const dxHat = aD * dx + (1 - aD) * state.dxHatPrev;

  const cutoff = config.minCutoff + config.beta * Math.abs(dxHat);
  const a = alphaFor(cutoff, dt);
  const xHat = a * x + (1 - a) * state.xHatPrev;

  return {
    value: xHat,
    state: {
      hasPrev: true,
      xPrev: x,
      dxPrev: dx,
      xHatPrev: xHat,
      dxHatPrev: dxHat,
      tPrev: tMs,
    },
  };
};
