import type { HandMeasurements } from '~/infrastructure/vision/handGeometry';

export type BowMotionState = {
  readonly hasPrev: boolean;
  readonly xPrev: number;
  readonly yPrev: number;
  readonly tPrevMs: number;
  readonly speed: number;
  readonly active: boolean;
  readonly quietMs: number;
  /**
   * Огибающая громкости: растёт быстро при гребке, спадает медленно.
   * Разворот смычка — скорость на миг падает, но огибающая держит звук
   * ровным: гребок туда-сюда звучит непрерывно и одинаково громко.
   */
  readonly level: number;
  /** Сглаженный дрейф (накопленное смещение/с): > порога = играем. */
  readonly drift: number;
};

export type BowMotion = {
  readonly speed: number;
  readonly active: boolean;
};

export type HandVibratoState = {
  readonly hasPrev: boolean;
  readonly baseline: number;
  readonly envelope: number;
  readonly direction: number;
  readonly lastCrossMs: number;
  readonly intervalsMs: readonly number[];
  readonly rateHz: number;
};

export type HandVibrato = {
  readonly depth: number;
  readonly rateHz: number;
};

const BOW_FULL_SPEED = 1.1;
/**
 * Порог накопленного смещения, доли кадра/с: выше — рука «ведёт смычок».
 */
/** Пауза после последнего движения руки, мс: дольше — тишина. */
const STOP_TIMEOUT_MS = 300;

/**
 * Удержание звука после остановки смычка, мс.
 *
 * Скрипач, доводя смычок до конца, на мгновение замедляется до нуля — и
 * звук НЕ обрывается: струна ещё звучит. Раньше удержание было 90 мс, и
 * на разворотах гребка звук «пшикал» и рвался. Теперь пауза в развороте
 * (даже полсекунды) держит базовую громкость, и гребок туда-сюда звучит
 * НЕПРЕРЫВНО. Полная тишина — только если смычок остановлен НАДОЛГО.
 */
/**
 * Смычок остановлен — звук обрывается МГНОВЕННО (0 мс удержания):
 * скорость ниже порога — тишина в том же кадре. Игрок дважды просил
 * «мгновенно». Развороты гребка держит гистерезис включения (OFF 0.12
 * ниже ON 0.2) и сглаживание скорости.
 */
/**
 * Мост через разворот гребка: 120 мс — развороты НЕ режутся (пауза
 * на развороте ~30–60 мс), но остановка руки ощущается МГНОВЕННОЙ
 * (~0.12 с — на границе восприятия «сразу»).
 */
const BOW_SMOOTHING_TAU_S = 0.04;
/**
 * Базовая громкость смычка, доля шкалы: активный смычок тянет звук даже
 * на малой скорости — плавное медленное движение звучит ровно и тянется,
 * а не шёпотом. Сверху добавляется скорость: быстрее ведёшь — громче.
 */
const BOW_BASE_LEVEL = 0.3;

/**
 * Атака огибающей, с: СОЗНАТЕЛЬНО медленнее полугребка (~120 мс) —
 * гребки туда-сюда УСРЕДНЯЮТСЯ: звук ровный, без толчков на каждом
 * гребке. Резкое начало громкости всё равно быстрое (~0.1 с).
 */
const LEVEL_ATTACK_TAU_S = 0.08;

/** Спад огибающей, с: разворот с задержкой — лёгкая пульсация. */
const LEVEL_DECAY_TAU_S = 0.18;
const VIBRATO_BASELINE_TAU_S = 0.5;
const VIBRATO_ENVELOPE_TAU_S = 0.18;
const VIBRATO_DEPTH_GAIN = 14;
const VIBRATO_MIN_AMPLITUDE = 0.003;
const VIBRATO_MIN_HALF_INTERVAL_MS = 55;
const VIBRATO_MAX_HALF_INTERVAL_MS = 190;
const VIBRATO_HISTORY_MS = 650;
const VIBRATO_DEFAULT_RATE_HZ = 5.5;

const clamp01 = (value: number): number => (value < 0 ? 0 : value > 1 ? 1 : value);

const smoothingAlpha = (dtSeconds: number, tauSeconds: number): number => {
  if (!Number.isFinite(dtSeconds) || dtSeconds <= 0) return 1;
  return 1 - Math.exp(-dtSeconds / tauSeconds);
};

export const initialBowMotionState = (): BowMotionState => ({
  hasPrev: false,
  xPrev: 0,
  yPrev: 0,
  tPrevMs: 0,
  speed: 0,
  active: false,
  quietMs: 0,
  level: 0,
  drift: 0,
});

export const initialHandVibratoState = (): HandVibratoState => ({
  hasPrev: false,
  baseline: 0.5,
  envelope: 0,
  direction: 0,
  lastCrossMs: 0,
  intervalsMs: [],
  rateHz: VIBRATO_DEFAULT_RATE_HZ,
});

export const measureBowMotion = (
  measurement: Pick<HandMeasurements, 'palmX' | 'height'>,
  tMs: number,
  state: BowMotionState,
  openness: number,
): { readonly motion: BowMotion; readonly state: BowMotionState } => {
  if (!state.hasPrev || !Number.isFinite(tMs)) {
    return {
      motion: { speed: 0, active: false },
      state: {
        ...state,
        hasPrev: true,
        xPrev: measurement.palmX,
        yPrev: measurement.height,
        tPrevMs: tMs,
      },
    };
  }

  const dtSeconds = (tMs - state.tPrevMs) / 1000;
  if (dtSeconds <= 0 || dtSeconds > 0.25) {
    const next = initialBowMotionState();
    return {
      motion: { speed: 0, active: false },
      state: {
        ...next,
        hasPrev: true,
        xPrev: measurement.palmX,
        yPrev: measurement.height,
        tPrevMs: tMs,
      },
    };
  }

  const dx = measurement.palmX - state.xPrev;
  const dy = measurement.height - state.yPrev;
  const rawSpeed = Math.hypot(dx, dy) / dtSeconds;
  const alpha = smoothingAlpha(dtSeconds, BOW_SMOOTHING_TAU_S);
  const speed = state.speed + alpha * (rawSpeed - state.speed);

  // НАКОПИТЕЛЬНОЕ СМЕЩЕНИЕ за окно ~300 мс: если рука сместилась —
  // «смычок ведёт», звук играет. Стоит на месте — смещение гаснет.
  // Это УСТОЙЧИВО к разворотам гребка: на развороте мгновенная скорость
  // проваливается, но НАКОПЛЕННЫЙ путь за 300 мс остаётся большим.
  const displacement = Math.hypot(dx, dy);
  const driftAlpha = smoothingAlpha(dtSeconds, 0.15);
  const drift = state.drift + driftAlpha * (displacement / dtSeconds - state.drift);

  // ГЕЙТ (binary): рука сдвинулась на >0.001 → stillMs = 0 (движение).
  // Не двигалась → stillMs растёт. Превысила STILL_TIMEOUT → тишина.
  // РУКА НИЖЕ = НОТА ВЫШЕ не влияет на гейт — это огибающая громкости.
  const stillMs = displacement < 0.001
    ? state.quietMs + dtSeconds * 1000
    : 0;

  // КУЛАК = смычок в руке. Раскрыл ладонь — смычок отпущен: тишина.
  // Дрейф > эпсилона = рука ДЕЙСТВИТЕЛЬНО движется (не дрожит на месте).
  const fistClosed = openness < 0.5;
  const active = fistClosed && stillMs < STOP_TIMEOUT_MS;

  // Огибающая громкости: атака по накопленному смещению — гребок тронулся,
  // звук тянется; спад медленный — развороты гребка не проваливают звук.
  const speedNorm = clamp01(drift / BOW_FULL_SPEED);
  const envelopeTau = speedNorm > state.level
    ? LEVEL_ATTACK_TAU_S
    : LEVEL_DECAY_TAU_S;
  const levelAlpha = smoothingAlpha(dtSeconds, envelopeTau);
  const level = state.level + levelAlpha * (speedNorm - state.level);

  return {
    motion: {
      speed: active
        ? clamp01(BOW_BASE_LEVEL + (1 - BOW_BASE_LEVEL) * level)
        : 0,
      active,
    },
    state: {
      hasPrev: true,
      xPrev: measurement.palmX,
      yPrev: measurement.height,
      tPrevMs: tMs,
      speed,
      active,
      quietMs: stillMs,
      level,
      drift,
    },
  };
};

export const measureHandVibrato = (
  height: number,
  tMs: number,
  state: HandVibratoState,
): { readonly vibrato: HandVibrato; readonly state: HandVibratoState } => {
  if (!state.hasPrev || !Number.isFinite(tMs)) {
    return {
      vibrato: { depth: 0, rateHz: state.rateHz },
      state: {
        ...state,
        hasPrev: true,
        baseline: height,
        lastCrossMs: tMs,
      },
    };
  }

  const dtSeconds = (tMs - state.lastCrossMs) / 1000;
  if (dtSeconds <= 0 || dtSeconds > 0.25) {
    const next = initialHandVibratoState();
    return {
      vibrato: { depth: 0, rateHz: next.rateHz },
      state: {
        ...next,
        hasPrev: true,
        baseline: height,
        lastCrossMs: tMs,
      },
    };
  }

  const baseline = state.baseline
    + smoothingAlpha(dtSeconds, VIBRATO_BASELINE_TAU_S) * (height - state.baseline);
  const deviation = height - baseline;
  const envelope = state.envelope
    + smoothingAlpha(dtSeconds, VIBRATO_ENVELOPE_TAU_S)
      * (Math.abs(deviation) - state.envelope);

  let direction = state.direction;
  let intervalsMs = state.intervalsMs;
  let lastCrossMs = state.lastCrossMs;
  if (deviation > VIBRATO_MIN_AMPLITUDE && direction !== 1) {
    if (direction === -1) {
      const intervalMs = tMs - lastCrossMs;
      if (intervalMs >= VIBRATO_MIN_HALF_INTERVAL_MS
        && intervalMs <= VIBRATO_MAX_HALF_INTERVAL_MS) {
        intervalsMs = [...intervalsMs, intervalMs].slice(-6);
      }
    }
    direction = 1;
    lastCrossMs = tMs;
  } else if (deviation < -VIBRATO_MIN_AMPLITUDE && direction !== -1) {
    if (direction === 1) {
      const intervalMs = tMs - lastCrossMs;
      if (intervalMs >= VIBRATO_MIN_HALF_INTERVAL_MS
        && intervalMs <= VIBRATO_MAX_HALF_INTERVAL_MS) {
        intervalsMs = [...intervalsMs, intervalMs].slice(-6);
      }
    }
    direction = -1;
    lastCrossMs = tMs;
  }

  const recentIntervalsMs = intervalsMs.filter((intervalMs) => {
    const windowMs = intervalsMs.length * intervalMs;
    return tMs - lastCrossMs <= VIBRATO_HISTORY_MS && windowMs > 0;
  });
  const detectedHz = recentIntervalsMs.length >= 2
    ? 1000 / (2 * recentIntervalsMs[recentIntervalsMs.length - 1]!)
    : 0;
  const rateHz = detectedHz === 0
    ? state.rateHz
    : state.rateHz + smoothingAlpha(dtSeconds, 0.12) * (detectedHz - state.rateHz);
  const depth = detectedHz === 0 ? 0 : clamp01(envelope * VIBRATO_DEPTH_GAIN);

  return {
    vibrato: { depth, rateHz },
    state: {
      hasPrev: true,
      baseline,
      envelope,
      direction,
      lastCrossMs,
      intervalsMs,
      rateHz,
    },
  };
};

/**
 * Бенд с вратами и гистерезисом: случайное движение не считается.
 *
 * Проблема, которую это решает: линейная карта «угол → бенд» срабатывала
 * от любого шума — рука чуть наклонилась, палец дрогнул, и нота ползла
 * сама по себе. Бенд должен быть НАМЕРЕННЫМ качанием.
 *
 * Как работает
 * ------------
 *  - точка отсчёта — угол пальца в момент нажатия; пока бенд не активен,
 *    точка МЕДЛЕННО следует за рукой (дрейф не копится, случайный наклон
 *    не превращается в бенд);
 *  - врата: качание сильнее ~13° включает бенд, возврат ближе ~7° —
 *    выключает; между порогами бенд держит состояние (гистерезис, как у
 *    гейта голоса) — нота не мигает;
 *  - в активе шкала идёт от ~10° до ~26°: включение сразу слышно.
 */
const BEND_ON_RAD = 0.22;
const BEND_OFF_RAD = 0.12;
const BEND_START_RAD = 0.18;
const BEND_FULL_RAD = 0.45;
/** Скорость привязки точки отсчёта к руке (доля за кадр). */
const BEND_REANCHOR_ALPHA = 0.06;

export type BendState = {
  /** Какой палец прижат: сменился — точка отсчёта заново. */
  readonly stop: number;
  readonly engaged: boolean;
  readonly refAngle: number | null;
};

export const initialBendState = (): BendState => ({
  stop: 0,
  engaged: false,
  refAngle: null,
});

/** Посчитать бенд из угла пальца и прошлого состояния. */
export const measureBend = (
  fingerStop: number,
  angle: number,
  state: BendState,
): { readonly bend: number; readonly state: BendState } => {
  if (fingerStop === 0) return { bend: 0, state: initialBendState() };

  // Новый палец — новая точка отсчёта: бенд начинается с нуля.
  const base: BendState = state.stop !== fingerStop
    ? { stop: fingerStop, engaged: false, refAngle: angle }
    : state;
  const ref = base.refAngle ?? angle;
  const dev = angle - ref;

  let engaged = base.engaged;
  if (engaged && dev < BEND_OFF_RAD) engaged = false;
  if (!engaged && dev > BEND_ON_RAD) engaged = true;

  if (engaged) {
    return {
      bend: clamp01((dev - BEND_START_RAD) / (BEND_FULL_RAD - BEND_START_RAD)),
      state: { stop: fingerStop, engaged: true, refAngle: ref },
    };
  }
  // Не в бенде: якорь медленно догоняет руку — дрейф не копится.
  const reanchored = ref + (angle - ref) * BEND_REANCHOR_ALPHA;
  return { bend: 0, state: { stop: fingerStop, engaged: false, refAngle: reanchored } };
};
