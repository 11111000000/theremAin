import type { ScaleSetting } from '~/domain/audio/scale';
import { snapMidi } from '~/domain/audio/scale';
import { noteName } from '~/domain/audio/noteMath';

/**
 * Линейка высоты: где сейчас рука, где границы нот и сколько осталось
 * до следующей. Игрок видит линейку и точку руки — «чуть двинул и
 * переключилось» становится читаемым движением к видимой границе.
 *
 * Пространство линейки — ПРОСТРАНСТВО РУКИ, не звука: вверх по линейке —
 * рука выше. Привязка инвертирована (рука ниже — нота выше), поэтому
 * верх линейки — низкие ноты, как позиции на грифе.
 *
 * Чистые функции: лад и спан на входе, полосы и границы на выходе.
 * Панель рисует их каждый кадр; расчет дешёвый (спан ~17 полутонов).
 */

export type PitchSpan = { readonly min: number; readonly max: number };

export type RulerBand = {
  /** MIDI прилипшей ноты полосы. */
  readonly midi: number;
  /** Подпись ноты: E3, G3, A4… */
  readonly name: string;
  /** Верх полосы в координате руки (0..1, 1 — рука выше). */
  readonly from: number;
  /** Низ полосы в координате руки. */
  readonly to: number;
};

const clamp01 = (value: number): number => Math.min(Math.max(value, 0), 1);

/** MIDI, который прозвучит при такой высоте руки (инверсия + спан). */
export const midiOfHeight = (height: number, span: PitchSpan): number =>
  span.min + (1 - clamp01(height)) * (span.max - span.min);

/** Координата руки для ноты: 1 — рука выше (низкая нота), 0 — ниже. */
export const heightOfMidi = (midi: number, span: PitchSpan): number =>
  clamp01((span.max - midi) / (span.max - span.min));

/**
 * Полосы нот в координате руки, сверху вниз (от низкой ноты к высокой).
 * Граница полосы — середина между соседними ступенями: совпадает с
 * прилипанием к ближайшей ноте. Свободный лад полос не имеет.
 */
export const rulerBands = (setting: ScaleSetting, span: PitchSpan): readonly RulerBand[] => {
  if (setting.kind === 'free') return [];

  const midis: number[] = [];
  for (let midi = Math.ceil(span.min); midi <= span.max; midi += 1) {
    if (Math.round(snapMidi(midi, setting)) === midi) midis.push(midi);
  }
  if (midis.length === 0) return [];

  const bands: RulerBand[] = [];
  for (let i = 0; i < midis.length; i += 1) {
    const midi = midis[i] ?? span.min;
    // Край линейки — не граница ноты: у нижней полосы выше только конец
    // хода руки, у верхней полосы ниже — тоже конец, а не соседняя нота.
    const upperMidi = i === 0 ? midi : ((midis[i - 1] ?? midi) + midi) / 2;
    const lowerMidi = i === midis.length - 1 ? midi : (midi + (midis[i + 1] ?? midi)) / 2;
    bands.push({
      midi,
      name: noteName(midi),
      // Рука выше — нота ниже: верх полосы у большего height.
      from: heightOfMidi(upperMidi, span),
      to: heightOfMidi(lowerMidi, span),
    });
  }
  return bands;
};

/** Полоса, в которой сейчас рука (куда указывает сырое значение). */
export const bandAtHeight = (
  height: number,
  setting: ScaleSetting,
  span: PitchSpan,
): RulerBand | null => {
  const bands = rulerBands(setting, span);
  if (bands.length === 0) return null;
  const midi = midiOfHeight(height, span);
  let nearest = bands[0] ?? null;
  let nearestAbs = Number.POSITIVE_INFINITY;
  for (const band of bands) {
    const abs = Math.abs(band.midi - midi);
    if (abs < nearestAbs) {
      nearestAbs = abs;
      nearest = band;
    }
  }
  return nearest;
};

/**
 * Сколько руки осталось до ближайшей границы ноты, в процентах полного
 * хода руки. null — границ нет (свободный лад).
 */
export const travelToBoundaryPercent = (
  height: number,
  setting: ScaleSetting,
  span: PitchSpan,
): number | null => {
  const bands = rulerBands(setting, span);
  if (bands.length === 0) return null;
  let nearest = Number.POSITIVE_INFINITY;
  for (const band of bands) {
    for (const edge of [band.from, band.to]) {
      // Края линейки (1 и 0) не переключают ноту — за ними конца хода.
      if (edge >= 1 || edge <= 0) continue;
      const abs = Math.abs(height - edge);
      if (abs < nearest) nearest = abs;
    }
  }
  return Number.isFinite(nearest) ? nearest * 100 : null;
};
