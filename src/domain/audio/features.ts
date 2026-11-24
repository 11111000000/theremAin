/**
 * Производные признаки микрофона: вибрато, дыхание, тембр, уровень.
 *
 * Постановка: docs/POSTANOVKA.md §8.5 — «каждый адаптер сводит свой поток к
 * конечному числу осей». Здесь считаются те оси, которые из потока кадров
 * выводятся напрямую, без участия детекторов.
 *
 * Все функции чистые: на вход — история кадров, на выход — число. Время
 * приходит аргументом там, где оно нужно (здесь — не нужно вовсе).
 */

import type { LevelFrame } from '~/domain/audio/types';

/** Нижняя граница дБ-шкалы уровня: −60 дБ считается тишиной. */
const LEVEL_FLOOR_DB = 60;

/** Доля кадров, которые смотрим назад при оценке дыхания. */
const BREATH_WINDOW_FRAMES = 24;

/**
 * Вес нового кадра в сглаживании дыхания. Среднее значение (0.5) реагировало
 * бы слишком быстро: одиночный шорох вспыхнул бы как вдох.
 */
const BREATH_EMA_ALPHA = 0.35;

const clamp01 = (value: number): number => (value < 0 ? 0 : value > 1 ? 1 : value);

/**
 * Стандартное отклонение MIDI-истории в центах (вибрато).
 *
 * Считаем именно разброс, а не отклонение от среднего: ровный тон, взятый
 * на полутон выше ноты, вибрато не даёт, а колебание вокруг любой высоты —
 * даёт. Пустая (или одноточечная) история — ноль: оценивать нечего.
 */
export const estimateVibrato = (midiHistory: readonly number[]): number => {
  if (midiHistory.length < 2) return 0;
  let sum = 0;
  for (const value of midiHistory) sum += value;
  const mean = sum / midiHistory.length;
  let acc = 0;
  for (const value of midiHistory) {
    const delta = value - mean;
    acc += delta * delta;
  }
  const variance = acc / midiHistory.length;
  return Math.sqrt(Math.max(0, variance)) * 100;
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
  const window = frames.length > BREATH_WINDOW_FRAMES
    ? frames.slice(frames.length - BREATH_WINDOW_FRAMES)
    : frames;
  const first = window[0];
  let value = first === undefined ? 0 : first.highFreqRatio;
  for (let i = 1; i < window.length; i += 1) {
    const frame = window[i];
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
