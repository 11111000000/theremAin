/**
 * Калибровка диапазона высоты под конкретный голос.
 *
 * Диапазон детекции по умолчанию (150…2500 Гц) — это «все тона, которые
 * вообще бывают», а не «тона, на которых человек свистит». Низкий голос и
 * высокий голос занимают в этом диапазоне разные куски, и инструмент,
 * спроектированный под весь диапазон, оказывается неудобным: крайние ноты
 * еле достаются, а середина всё равно звучит.
 *
 * Калибровка сужает диапазон до того, что человек реально выдаёт. Важно:
 * сужаться должны ВСЕ три вещи сразу — диапазон трекера (что считается
 * высотой), шкала оси (как значение оси читается) и диапазон параметра
 * голоса (во что ось превращается). Сузить только одно — значит разъехать
 * шкалу с параметром: ось останется 0…1, а параметр поедет.
 *
 * Функции здесь чистые: время и случайность приходят аргументом.
 */

/** Диапазон высоты, Гц. */
export type PitchRange = {
  readonly minHz: number;
  readonly maxHz: number;
};

/** Ниже этой частоты слушать бессмысленно, Гц. */
export const CALIBRATION_FLOOR_HZ = 80;

/** Выше — тембры, а не свист, Гц. */
export const CALIBRATION_CEILING_HZ = 4000;

/** Минимальный размах калиброванного диапазона, Гц (≈октава). */
export const CALIBRATION_MIN_SPAN_HZ = 130;

/** Сколько замеров нужно, чтобы вообще верить оценке. */
export const CALIBRATION_MIN_SAMPLES = 8;

/** Нижний квантиль: выкидываем провалы и случайные пики. */
export const CALIBRATION_LOW_QUANTILE = 0.1;

/** Верхний квантиль: тот же смысл с другой стороны. */
export const CALIBRATION_HIGH_QUANTILE = 0.9;

/** Запас по краям: свист редко попадает в самый край своего диапазона. */
export const CALIBRATION_PAD_RATIO = 1.05;

/**
 * Оценить диапазон по замерам высоты.
 *
 * Квантили вместо минимума и максимума: один фальшивый пик (щелчок, стук
 * в микрофон) не должен растягивать инструмент на лишнюю октаву. Замеров
 * меньше минимума — оценки нет: честнее сказать «не вышло», чем угадать.
 */
export const estimatePitchRange = (samplesHz: readonly number[]): PitchRange | null => {
  const clean = samplesHz
    .filter((hz) => Number.isFinite(hz) && hz > 0)
    .sort((a, b) => a - b);
  if (clean.length < CALIBRATION_MIN_SAMPLES) return null;

  const lowIndex = Math.floor((clean.length - 1) * CALIBRATION_LOW_QUANTILE);
  const highIndex = Math.ceil((clean.length - 1) * CALIBRATION_HIGH_QUANTILE);
  const low = clean[lowIndex] ?? clean[0];
  const high = clean[highIndex] ?? clean[clean.length - 1];
  if (low === undefined || high === undefined) return null;

  let minHz = low * CALIBRATION_PAD_RATIO;
  let maxHz = high * CALIBRATION_PAD_RATIO;

  // Слишком узкий диапазон — инструмент без хода: расширяем вокруг центра.
  if (maxHz - minHz < CALIBRATION_MIN_SPAN_HZ) {
    const center = (minHz + maxHz) / 2;
    minHz = center - CALIBRATION_MIN_SPAN_HZ / 2;
    maxHz = center + CALIBRATION_MIN_SPAN_HZ / 2;
  }

  minHz = Math.max(CALIBRATION_FLOOR_HZ, Math.round(minHz));
  maxHz = Math.min(CALIBRATION_CEILING_HZ, Math.round(maxHz));
  return { minHz, maxHz };
};

/** Диапазон в MIDI — для параметра голоса и шкалы оси. */
export const pitchRangeToMidi = (
  range: PitchRange,
  hzToMidi: (hz: number) => number,
): { readonly minMidi: number; readonly maxMidi: number } => ({
  minMidi: hzToMidi(range.minHz),
  maxMidi: hzToMidi(range.maxHz),
});
