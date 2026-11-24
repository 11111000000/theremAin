/**
 * Производные признаки микрофона: вибрато, дыхание, тембр, уровень.
 *
 * Постановка: docs/POSTANOVKA.md §8.5 — «каждый адаптер сводит свой поток к
 * конечному числу осей». Здесь считаются те оси, которые из потока кадров
 * выводятся напрямую, без участия детекторов.
 *
 * Все функции чистые: на вход — история замеров, на выход — число. Время
 * приходит аргументом там, где оно нужно: без меток времени нельзя
 * отличить «часто менялось» от «менялось медленно», а для частоты вибрато
 * это ровно то, что нужно знать.
 */

import type { LevelFrame } from '~/domain/audio/types';

/** Нижняя граница дБ-шкалы уровня: −60 дБ считается тишиной. */
const LEVEL_FLOOR_DB = 60;

/**
 * Окно оценки дыхания, мс.
 *
 * Окно меряется ВРЕМЕНЕМ, а не числом кадров. Кадров в секунду плавает (rAF
 * на 60-Гц экране — 60, на 30-Гц — 30, в фоновой вкладке — ещё реже), и окно
 * в кадрах растягивало бы или сжимало бы реакцию вместе с ними: одна и та же
 * пауза перед вдохом ждала бы 50 мс при 60 Гц и 100 мс при 30 Гц.
 */
export const BREATH_WINDOW_MS = 400;

/**
 * Постоянная времени сглаживания дыхания, мс.
 *
 * Сглаживание экспоненциальное, но вес нового кадра считается от ВРЕМЕНИ
 * между кадрами, а не фиксированный: иначе при 30 Гц кадр весил бы вдвое
 * больше, чем при 60 Гц, и одна и та же физика дыхания давала бы разный
 * отклик. 60 мс — вдох успевает начаться, одиночный шорох ещё не успевает
 * выглядеть вдохом.
 */
export const BREATH_TAU_MS = 60;

/**
 * Потолок истории дыхания, кадры.
 *
 * Экспортируется, потому что адаптер должен помнить ровно столько кадров,
 * сколько нужно признаку: хранить больше — тратить память впустую, хранить
 * меньше — получать окно, которого признак не просил. 64 кадра покрывают окно
 * в 400 мс даже при 10 Гц опроса.
 */
export const BREATH_HISTORY_MAX_FRAMES = 64;

const clamp01 = (value: number): number => (value < 0 ? 0 : value > 1 ? 1 : value);

/**
 * Замер сглаженной высоты: MIDI и метка времени.
 *
 * Время обязательно: без него частоту колебаний посчитать нечем — по одним
 * числам не известно, быстро они менялись или медленно.
 */
export type VibratoSample = {
  readonly midi: number;
  /** Мс аудио-часов сценария. */
  readonly atMs: number;
};

/** Оценка вибрато: глубина в центах и частота в Гц. */
export type VibratoEstimate = {
  /** Разброс высоты вокруг средней, центы. */
  readonly depthCents: number;
  /** Частота колебаний, Гц; 0 — колебаний нет. */
  readonly rateHz: number;
};

/** Минимум замеров, без которых частоту вибрато оценивать нечем. */
const VIBRATO_MIN_SAMPLES = 4;

/**
 * Минимальная длительность окна вибрато, мс.
 *
 * 300 мс — меньше двух периодов даже на верхней границе правдоподобного
 * диапазона (8 Гц → период 125 мс), и оценка частоты была бы случайной.
 */
const VIBRATO_MIN_WINDOW_MS = 300;

/** Нижняя граница правдоподобной частоты вибрато, Гц. */
const VIBRATO_MIN_RATE_HZ = 3;

/** Верхняя граница правдоподобной частоты вибрато, Гц. */
const VIBRATO_MAX_RATE_HZ = 8;

/**
 * Запас на границах правдоподобного диапазона, Гц.
 *
 * Оценка частоты — вещественная величина с погрешностью интерполяции: вибрато
 * ровно 3 Гц считается как 2.99994 Гц. Без запаса такая частота отваливалась
 * бы в ноль из-за одного округления — ровно на границе.
 */
const VIBRATO_RATE_EPSILON_HZ = 1e-3;

/**
 * Вибрато: глубина и частота колебаний высоты.
 *
 * Глубина — стандартное отклонение центов вокруг средней (разброс, а не
 * отклонение от опорной ноты: ровный тон, взятый на полутон выше, вибрато не
 * даёт, а колебание вокруг любой высоты — даёт).
 *
 * Частота — оценка по пересечениям средней линии: detrend (вычитаем среднее)
 * и считаем переходы снизу вверх. Один такой переход — одно колебание, то
 * есть полный период; момент пересечения интерполируется между кадрами, и
 * частота считается как обратная величина среднего периода (нужно минимум
 * два пересечения — по одному период не измерить). Частоты вне 3…8 Гц не
 * выдаём: это не вибрато, а шум детектора (или дрожание рук), и «вибрато
 * 40 Гц» в параметре было бы враньём.
 *
 * Короткая история (меньше `VIBRATO_MIN_SAMPLES` или короче
 * `VIBRATO_MIN_WINDOW_MS`) — ноль: оценивать нечего.
 */
export const estimateVibrato = (history: readonly VibratoSample[]): VibratoEstimate => {
  if (history.length < VIBRATO_MIN_SAMPLES) return { depthCents: 0, rateHz: 0 };

  const first = history[0];
  const last = history[history.length - 1];
  if (first === undefined || last === undefined) return { depthCents: 0, rateHz: 0 };

  const spanMs = last.atMs - first.atMs;
  if (!Number.isFinite(spanMs) || spanMs < VIBRATO_MIN_WINDOW_MS) {
    return { depthCents: 0, rateHz: 0 };
  }

  let sum = 0;
  for (const sample of history) sum += sample.midi;
  const mean = sum / history.length;

  let squares = 0;
  for (const sample of history) {
    const delta = sample.midi - mean;
    squares += delta * delta;
  }
  const depthCents = Math.sqrt(Math.max(0, squares / history.length)) * 100;

  // Момент пересечения интерполируется между двумя кадрами: без этого частота
  // квантуется шагом «переходы ÷ окно» (около 1 Гц при окне в секунду), и
  // вибрато 4,5 Гц и 5,5 Гц выглядели бы одинаково.
  const crossingTimes: number[] = [];
  let previous = first.midi - mean;
  let previousAtMs = first.atMs;
  for (let i = 1; i < history.length; i += 1) {
    const sample = history[i];
    if (sample === undefined) break;
    const current = sample.midi - mean;
    if (previous < 0 && current >= 0) {
      // Точка, где отрезок между кадрами пересекает среднюю линию.
      const span = current - previous;
      const ratio = span > 0 ? -previous / span : 0;
      crossingTimes.push(previousAtMs + ratio * (sample.atMs - previousAtMs));
    }
    previous = current;
    previousAtMs = sample.atMs;
  }

  // Частота — обратная величина среднего периода между пересечениями. По
  // одному пересечению период не измерить, поэтому нужно хотя бы два.
  let rateHz = 0;
  if (crossingTimes.length >= 2) {
    const firstCross = crossingTimes[0] ?? 0;
    const lastCross = crossingTimes[crossingTimes.length - 1] ?? 0;
    const meanPeriodMs = (lastCross - firstCross) / (crossingTimes.length - 1);
    if (meanPeriodMs > 0) rateHz = 1000 / meanPeriodMs;
  }
  const plausible = rateHz >= VIBRATO_MIN_RATE_HZ - VIBRATO_RATE_EPSILON_HZ
    && rateHz <= VIBRATO_MAX_RATE_HZ + VIBRATO_RATE_EPSILON_HZ;

  return { depthCents, rateHz: plausible ? rateHz : 0 };
};

/**
 * Признак дыхания/шума 0..1 из доли высокочастотной энергии.
 *
 * Свист даёт мало высокочастотной энергии, вдох — много. Кадры
 * сглаживаются экспоненциально: дыхание — процесс медленный, одиночный
 * шорох не должен выглядеть как вдох.
 *
 * Вес кадра вычисляется из времени между кадрами (`BREATH_TAU_MS`), поэтому
 * отклик одинаков при любой частоте кадров, а окно отсекается по времени
 * (`BREATH_WINDOW_MS`), а не по числу кадров.
 */
export const estimateBreath = (frames: readonly LevelFrame[]): number => {
  if (frames.length === 0) return 0;
  const last = frames[frames.length - 1];
  if (last === undefined) return 0;

  const cutoff = last.timestampMs - BREATH_WINDOW_MS;
  const recent = frames.filter((frame) => frame.timestampMs >= cutoff);
  const first = recent[0];
  let value = first === undefined ? 0 : first.highFreqRatio;
  let previousAtMs = first?.timestampMs ?? last.timestampMs;
  for (let i = 1; i < recent.length; i += 1) {
    const frame = recent[i];
    if (frame === undefined) break;
    const ratio = frame.highFreqRatio;
    const dtMs = frame.timestampMs - previousAtMs;
    // Вес из времени: alpha = 1 − e^(−dt/τ). При dt → 0 вес → 0, при большом
    // dt → 1: и медленный, и быстрый поток кадров дают одну и ту же кривую.
    const alpha = dtMs > 0 ? 1 - Math.exp(-dtMs / BREATH_TAU_MS) : 1;
    value = value + alpha * (ratio - value);
    previousAtMs = frame.timestampMs;
  }
  return clamp01(value);
};

/**
 * Нормализация центроида в 0..1 по диапазону [lowHz, highHz] — по логарифму.
 *
 * Частота слышится логарифмически: октава — это всегда одна и та же доля
 * шкалы, независимо от абсолютной частоты. На линейной шкале половина
 * «яркости» пришлась бы на верхнюю октаву, а низкие свисты жались в угол.
 *
 * Вырожденный диапазон (high ≤ low) отдаёт 0.5: тембр в этом случае не
 * определён, и ни 0, ни 1 не сказали бы об этом ничего.
 */
export const normalizeCentroid = (centroidHz: number, lowHz: number, highHz: number): number => {
  if (!Number.isFinite(centroidHz) || centroidHz <= 0) return 0;
  if (!Number.isFinite(lowHz) || !Number.isFinite(highHz)) return 0.5;
  if (highHz <= lowHz || lowHz <= 0) return 0.5;
  return clamp01(Math.log(centroidHz / lowHz) / Math.log(highHz / lowHz));
};

/**
 * Нормализация RMS в 0..1 по перцептивной шкале.
 *
 * Шкала дБ, а не линейная: в линейной шкале полезный сигнал (свист) и шум
 * микрофона отличаются в разы, и ось «уровень» работала бы только в шуме.
 * От −60 дБ (порог тишины) до 0 дБ (полная громкость) — ровно 0…1.
 */
export const normalizeLevel = (rms: number): number => {
  if (!(rms > 0)) return 0;
  const db = 20 * Math.log10(rms);
  return clamp01((db + LEVEL_FLOOR_DB) / LEVEL_FLOOR_DB);
};
