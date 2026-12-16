/**
 * Шина приложения: всё, что звучит, сходится здесь.
 *
 * Граф (docs/POSTANOVKA.md §9.1 плюс ветка задержки из банка параметров)
 *
 *   input → masterGain ─┬→ dryGain ─────────────────────────────┐
 *                       ├→ delaySend → delay → delayOut ───────┤
 *                       │                 delay → feedback ──→ delay
 *                       └→ reverbSend → convolver → wetGain ───┤
 *                                                            ↓
 *                                        panner → ширина → merger → output
 *                                                                  │
 *                                                         limiter (пики)
 *                                                                  │
 *                                                            analyser → destination
 *
 * Зачем ветки
 * -----------
 * Реверб, задержка и панорама — эффекты уровня шины, а не голоса: иначе
 * пришлось бы дублировать их для каждого инструмента, а привязка «крутить
 * накал» работала бы только для голоса. Шина — единственное место, где
 * живут пространственные параметры.
 *
 * Накал
 * -----
 * «Накал» — это смесь dry/wet: `setReverb(mix)` ставит сухую ветку в
 * `1 − mix`, мокрую — в `mix`. При `mix = 0` звук сухой, при `mix = 0.7`
 * реверб слышен, но голос всё ещё различим.
 *
 * Ширина стерео
 * -------------
 * Mid/side-матрица: ширина 0 — моно, 0.5 — исходная ширина, 1 — вдвое
 * шире исходной. Считается через splitter/merger, потому что «развести»
 * и «свести» каналы по-другому нельзя.
 *
 * Матрица восстанавливается честно: `outL = mid − w·side`,
 * `outR = mid + w·side`, где `side = (R − L)/2`. Мерджер не смешивает
 * каналы — каждый его вход попадает в свой канал выхода, поэтому на вход 0
 * идёт левая сумма, а на вход 1 — правая. Иначе получилось бы «mid влево,
 * side вправо»: моно-источник (голос) звучал бы только в левом наушнике,
 * а «ширина 0» означала бы не моно, а «только левое ухо».
 *
 * Ограничитель
 * ------------
 * Сумма голоса, перкуссии, баса и «хвостов» эффектов может превысить
 * полную шкалу: колонки жёстко клипируют, и это слышно как хрип (жалоба
 * игрока: «динамики хрипят, звук должен быть плавным и чистым»). Перед
 * анализатором стоит мягкий ограничитель: тихая игра проходит без
 * изменений, пики выше −6 дБФС прибираются плавно.
 */

import { createImpulseResponse } from '~/infrastructure/audio/reverb';
import { rampTarget } from '~/infrastructure/audio/ramp';

/** Шина приложения. */
export type MasterBus = {
  /** Вход шины: сюда сходятся все инструменты. */
  readonly input: GainNode;
  /** Выход шины: всё, что должно быть слышно. */
  readonly output: GainNode;
  /** Анализатор самопрослушивания (§9.2). */
  readonly analyser: AnalyserNode;
  /** Накал: 0…0.7 — доля реверба. */
  readonly setReverb: (mix: number) => void;
  /** Панорама: −1…1. */
  readonly setPan: (pan: number) => void;
  /** Ширина стерео: 0 — моно, 0.5 — исходная, 1 — максимум. */
  readonly setWidth: (width: number) => void;
  /** Время задержки, с. */
  readonly setDelayTime: (seconds: number) => void;
  /** Обратная связь задержки, 0…0.7. */
  readonly setDelayFeedback: (feedback: number) => void;
  /** Разъединить узлы шины. */
  readonly stop: () => void;
};

/**
 * Начальные значения и времена рамп: как в банке параметров
 * (docs/INPUT-BUS.md §4).
 *
 * Шина не читает банк: банк — это про язык приложения, а шина — про звук.
 * Но значения по умолчанию у них должны совпадать, иначе приложение до
 * первой привязки звучало бы не так, как описано в банке.
 */
const DEFAULT_REVERB_MIX = 0.15;
const DEFAULT_PAN = 0;
const DEFAULT_WIDTH = 0.5;
const DEFAULT_DELAY_TIME_S = 0.25;
const DEFAULT_DELAY_FEEDBACK = 0.2;

const REVERB_RAMP_MS = 120;
const PAN_RAMP_MS = 40;
const WIDTH_RAMP_MS = 120;
const DELAY_TIME_RAMP_MS = 200;
const DELAY_FEEDBACK_RAMP_MS = 120;

/** Границы параметров шины: за ними звук уже не имеет смысла. */
const MAX_REVERB_MIX = 1;
const MAX_DELAY_TIME_S = 0.6;
const MAX_DELAY_FEEDBACK = 0.7;

/**
 * Коэффициент бокового сигнала при максимальной ширине.
 *
 * Ширина 0.5 — исходная картинка (боковой сигнал не меняется), ширина 1 —
 * боковой сигнал вдвое сильнее исходного. Отсюда `w = ширина · 2`.
 */
const MAX_SIDE_GAIN = 2;

/** Порог ограничителя, дБФС: трогает только пики, тихая игра проходит. */
const LIMITER_THRESHOLD_DB = -6;
/** Колено, дБ: мягкий вход ограничения вместо резкого излома. */
const LIMITER_KNEE_DB = 6;
/** Отношение сжатия: пики прибираются, но звук не «накачивается». */
const LIMITER_RATIO = 16;
/** Атака, с: короче — успевает поймать сам пик клипирования. */
const LIMITER_ATTACK_S = 0.002;
/** Восстановление, с: заметно дольше атаки — без дрожания на ударах. */
const LIMITER_RELEASE_S = 0.25;

const clamp = (value: number, min: number, max: number): number =>
  value < min ? min : value > max ? max : value;

const clamp01 = (value: number): number => clamp(value, 0, 1);

/**
 * Создать шину.
 *
 * @param ctx         звуковой контекст
 * @param destination куда уходит выход шины (обычно `ctx.destination`)
 */
export const createMasterBus = (ctx: AudioContext, destination: AudioNode): MasterBus => {
  const input = ctx.createGain();
  const masterGain = ctx.createGain();
  input.connect(masterGain);

  // ── Сухая ветка ────────────────────────────────────────────────────────
  const dryGain = ctx.createGain();
  masterGain.connect(dryGain);

  // ── Ветка задержки ─────────────────────────────────────────────────────
  const delaySend = ctx.createGain();
  const delay = ctx.createDelay();
  const delayOut = ctx.createGain();
  const feedback = ctx.createGain();
  masterGain.connect(delaySend);
  delaySend.connect(delay);
  delay.connect(delayOut);
  // Обратная связь: часть задержанного сигнала возвращается в задержку.
  delay.connect(feedback);
  feedback.connect(delay);

  // ── Ветка реверба ──────────────────────────────────────────────────────
  const reverbSend = ctx.createGain();
  const convolver = ctx.createConvolver();
  const wetGain = ctx.createGain();
  convolver.buffer = createImpulseResponse(ctx);
  masterGain.connect(reverbSend);
  reverbSend.connect(convolver);
  convolver.connect(wetGain);

  // ── Панорама ───────────────────────────────────────────────────────────
  const panner = ctx.createStereoPanner();
  dryGain.connect(panner);
  delayOut.connect(panner);
  wetGain.connect(panner);

  // ── Ширина стерео: mid/side ────────────────────────────────────────────
  const splitter = ctx.createChannelSplitter(2);
  const merger = ctx.createChannelMerger(2);
  const midSum = ctx.createGain();
  const sideLeft = ctx.createGain();
  const sideRight = ctx.createGain();
  const sideSum = ctx.createGain();
  const midGain = ctx.createGain();
  const sideGain = ctx.createGain();
  const sideInvert = ctx.createGain();
  const leftSum = ctx.createGain();
  const rightSum = ctx.createGain();

  // mid = (L + R) / 2, side = (R − L) / 2.
  midSum.gain.value = 0.5;
  sideLeft.gain.value = -0.5;
  sideRight.gain.value = 0.5;
  midGain.gain.value = 1;
  // Инвертор: у merger'а нет «минуса» на входе — каждый вход попадает в
  // свой канал выхода, поэтому левая сумма собирается из двух веток.
  sideInvert.gain.value = -1;
  // Ширина живёт здесь: 0 — моно, 0.5 — исходная картинка, 1 — боковой
  // сигнал вдвое сильнее исходного.
  sideGain.gain.value = DEFAULT_WIDTH * MAX_SIDE_GAIN;

  panner.connect(splitter);
  splitter.connect(midSum, 0);
  splitter.connect(midSum, 1);
  splitter.connect(sideLeft, 0);
  splitter.connect(sideRight, 1);
  sideLeft.connect(sideSum);
  sideRight.connect(sideSum);
  midSum.connect(midGain);
  sideSum.connect(sideGain);

  // Восстановление матрицы: слева mid − w·side, справа mid + w·side.
  midGain.connect(leftSum);
  sideGain.connect(sideInvert);
  sideInvert.connect(leftSum);
  midGain.connect(rightSum);
  sideGain.connect(rightSum);

  // Мерджер не смешивает каналы: вход 0 — левый канал, вход 1 — правый.
  leftSum.connect(merger, 0, 0);
  rightSum.connect(merger, 0, 1);

  const output = ctx.createGain();
  merger.connect(output);

  // ── Ограничитель: страховка от хрипа клипирования на колонках ─────────
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = LIMITER_THRESHOLD_DB;
  limiter.knee.value = LIMITER_KNEE_DB;
  limiter.ratio.value = LIMITER_RATIO;
  limiter.attack.value = LIMITER_ATTACK_S;
  limiter.release.value = LIMITER_RELEASE_S;
  output.connect(limiter);

  // ── Самопрослушивание ──────────────────────────────────────────────────
  // Анализатор врезан в выход: он должен слышать ровно то, что уходит в
  // колонки, — иначе показания индикатора не совпали бы со звуком.
  const analyser = ctx.createAnalyser();
  limiter.connect(analyser);
  analyser.connect(destination);

  // Начальное состояние — как в банке параметров.
  dryGain.gain.value = 1 - DEFAULT_REVERB_MIX;
  wetGain.gain.value = DEFAULT_REVERB_MIX;
  panner.pan.value = DEFAULT_PAN;
  delay.delayTime.value = DEFAULT_DELAY_TIME_S;
  feedback.gain.value = DEFAULT_DELAY_FEEDBACK;

  const setReverb = (mix: number): void => {
    const wet = clamp(mix, 0, MAX_REVERB_MIX);
    const at = ctx.currentTime;
    rampTarget(dryGain.gain, 1 - wet, REVERB_RAMP_MS, at);
    rampTarget(wetGain.gain, wet, REVERB_RAMP_MS, at);
  };

  const setPan = (pan: number): void => {
    rampTarget(panner.pan, clamp(pan, -1, 1), PAN_RAMP_MS, ctx.currentTime);
  };

  const setWidth = (width: number): void => {
    const value = clamp01(width);
    rampTarget(sideGain.gain, value * MAX_SIDE_GAIN, WIDTH_RAMP_MS, ctx.currentTime);
  };

  const setDelayTime = (seconds: number): void => {
    const value = clamp(seconds, 0, MAX_DELAY_TIME_S);
    rampTarget(delay.delayTime, value, DELAY_TIME_RAMP_MS, ctx.currentTime);
  };

  const setDelayFeedback = (value: number): void => {
    const feedbackValue = clamp(value, 0, MAX_DELAY_FEEDBACK);
    rampTarget(feedback.gain, feedbackValue, DELAY_FEEDBACK_RAMP_MS, ctx.currentTime);
  };

  const stop = (): void => {
    for (const node of [
      input,
      masterGain,
      dryGain,
      delaySend,
      delay,
      delayOut,
      feedback,
      reverbSend,
      convolver,
      wetGain,
      panner,
      splitter,
      midSum,
      sideLeft,
      sideRight,
      sideSum,
      midGain,
      sideGain,
      sideInvert,
      leftSum,
      rightSum,
      merger,
      output,
      limiter,
      analyser,
    ]) {
      node.disconnect();
    }
  };

  return {
    input,
    output,
    analyser,
    setReverb,
    setPan,
    setWidth,
    setDelayTime,
    setDelayFeedback,
    stop,
  };
};
