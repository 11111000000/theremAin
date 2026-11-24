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
 * Сколько кадров смотрим назад при оценке дыхания.
 *
 * Экспортируется, потому что адаптер должен помнить ровно столько кадров,
 * сколько нужно признаку: хранить больше — тратить память впустую, хранить
 * меньше — получать окно, которого признак не просил.
 */
export const BREATH_WINDOW_FRAMES = 24;

/**
 * Вес нового кадра в сглаживании дыхания. Среднее значение (0.5) реагировало
 * бы слишком быстро: одиночный шорох вспыхнул бы как вдох.
 */
const BREATH_EMA_ALPHA = 0.35;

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
 * Вибрато: глубина и частота колебаний высоты.
 *
 * Глубина — стандартное отклонение центов вокруг средней (разброс, а не
 * отклонение от опорной ноты: ровный тон, взятый на полутон выше, вибрато не
 * даёт, а колебание вокруг любой высоты — даёт).
 *
 * Частота — оценка по пересечениям средней линии: detrend (вычитаем среднее)
 * и считаем переходы снизу вверх. Один такой переход — одно колебание, то
 * есть полный период, поэтому частота равна числу переходов, делённому на
 * длительность окна. Частоты вне 3…8 Гц не выдаём: это не вибрато, а шум
 * детектора (или дрожание рук), и «вибрато 40 Гц» в параметре было бы
 * враньём.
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

  let crossings = 0;
  let previous = first.midi - mean;
  for (let i = 1; i < history.length; i += 1) {
    const current = (history[i]?.midi ?? mean) - mean;
    if (previous < 0 && current >= 0) crossings += 1;
    previous = current;
  }
  const rateHz = crossings / (spanMs / 1000);
  const plausible = rateHz >= VIBRATO_MIN_RATE_HZ && rateHz <= VIBRATO_MAX_RATE_HZ;

  return { depthCents, rateHz: plausible ? rateHz : 0 };
};

/**
 * Признак дыхания/шума 0..1 из доли высокочастотной энергии.
 *
 * Свист даёт мало высокочастотной энергии, вдох — много. Кадры
 * сглаживаются экспоненциально: дыхание — процесс медленный, одиночный
 * шорох не должен выглядеть как вдох.
 */
export const estimateBreath = (frames: readonly LevelFrame[]): number => {
  if (frames.length === 0) return 0;
  const recent = frames.length > BREATH_WINDOW_FRAMES
    ? frames.slice(frames.length - BREATH_WINDOW_FRAMES)
    : frames;
  const first = recent[0];
  let value = first === undefined ? 0 : first.highFreqRatio;
  for (let i = 1; i < recent.length; i += 1) {
    const frame = recent[i];
    const ratio = frame === undefined ? 0 : frame.highFreqRatio;
    value = value + BREATH_EMA_ALPHA * (ratio - value);
  }
  return clamp01(value);
};

/**
 * Нормализация центроида в 0..1 по диапазону [lowHz, highHz].
 *
 * Вырожденный диапазон (high ≤ low) отдаёт 0.5: тембр в этом случае не
 * определён, и ни 0, ни 1 не сказали бы об этом ничего.
 */
export const normalizeCentroid = (centroidHz: number, lowHz: number, highHz: number): number => {
  const span = highHz - lowHz;
  if (span <= 0) return 0.5;
  return clamp01((centroidHz - lowHz) / span);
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
