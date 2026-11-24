/**
 * Математика нот: MIDI ↔ частота ↔ имя.
 *
 * Почему отдельный файл
 * ---------------------
 * Три разных места должны считать «одну и ту же» высоту: трекер высоты
 * (MIDI), синтез голоса (Гц) и индикатор ноты (имя). Если каждое из них
 * переписывает формулу `440 * 2^((midi - 69) / 12)` у себя, расхождение
 * между ними — вопрос времени: голос звучит на полутон ниже, чем показывает
 * индикатор, и это видно только слушателю.
 *
 * Здесь только чистые функции: ни Web Audio, ни DOM, ни часов.
 */

/** Концертная нота ля: MIDI-номер 69. */
export const A4_MIDI = 69;

/** Частота концертной ноты ля, Гц. */
export const A4_HZ = 440;

/** Число полутонов в октаве. */
const SEMITONES_PER_OCTAVE = 12;

/**
 * MIDI → частота, Гц.
 *
 * Стандартное равномерное temperament: октава — удвоение частоты, полутон —
 * множитель 2^(1/12).
 */
export const midiToHz = (midi: number): number =>
  A4_HZ * 2 ** ((midi - A4_MIDI) / SEMITONES_PER_OCTAVE);

/**
 * Частота → MIDI.
 *
 * Обратна `midiToHz`; на частотах вне музыкального диапазона (0 или
 * отрицательных) возвращает NaN — вызывающий решает, что с этим делать,
 * молчаливый ноль был бы хуже: «ноль» — это до-диез-октавы, а не «не знаю».
 */
export const hzToMidi = (hz: number): number => {
  if (!(hz > 0)) return Number.NaN;
  return A4_MIDI + SEMITONES_PER_OCTAVE * Math.log2(hz / A4_HZ);
};

/**
 * Границы шкалы высоты в MIDI по частотам.
 *
 * Шкалу оси задают частоты (старт и стоп трекера), а индикатор и привязки
 * думают в MIDI. Перевод живёт здесь, чтобы «низ шкалы» был одним и тем же
 * числом у всех: иначе голос и индикатор разошлись бы на полутон.
 */
export const midiScaleFromHz = (
  minHz: number,
  maxHz: number,
): { readonly min: number; readonly max: number } => ({
  min: hzToMidi(minHz),
  max: hzToMidi(maxHz),
});

/**
 * MIDI → шкала 0…1 по границам шкалы.
 *
 * Обратна `unitToMidi`. Битая шкала (max ≤ min) даёт ноль, а не NaN: ось
 * без высоты — это «нет данных», а NaN разъедал бы всю цепочку
 * трансформации и всплыл бы в параметре как испорченный звук.
 */
export const midiToUnit = (midi: number, min: number, max: number): number => {
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return 0;
  const unit = (midi - min) / (max - min);
  return Math.min(Math.max(unit, 0), 1);
};

/**
 * Шкала 0…1 → MIDI по границам шкалы.
 *
 * Обратна `midiToUnit`: значение оси нормализовано, а индикатору нужна нота.
 * Битая шкала даёт NaN — вызывающий сам решает, что это значит (обычно:
 * высоты нет).
 */
export const unitToMidi = (unit: number, min: number, max: number): number => {
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return Number.NaN;
  const clamped = Math.min(Math.max(unit, 0), 1);
  return min + clamped * (max - min);
};

/**
 * Отклонение от ближайшей ступени, центы.
 *
 * Индикатор показывает «A4 +12¢»: имя — ближайшая ступень, а центы —
 * насколько звук от неё ушёл. Знак тот же, что у `centsBetween`: выше — плюс.
 */
export const centsFromMidi = (midi: number): number => {
  if (!Number.isFinite(midi)) return Number.NaN;
  return (midi - Math.round(midi)) * 100;
};

/** Имена ступеней: индекс — ступень внутри октавы. */
const STEP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/**
 * Имя ноты: «A4», «C#3».
 *
 * Октава считается по MIDI-конвенции: MIDI 60 — «C4» (средняя нота фортепиано
 * называется C4, хотя в другой нотации — C3). Индикатор показывает то, на что
 * играет музыкант, поэтому конвенция должна быть явной.
 */
export const noteName = (midi: number): string => {
  if (!Number.isFinite(midi)) return '—';
  const rounded = Math.round(midi);
  const step = ((rounded % 12) + 12) % 12;
  const octave = Math.floor(rounded / 12) - 1;
  return `${STEP_NAMES[step]}${octave}`;
};

/**
 * Отклонение в центах между двумя частотами.
 *
 * 100 центов — полутон. Знак важен: «выше» — положительное.
 */
export const centsBetween = (fromHz: number, toHz: number): number => {
  if (!(fromHz > 0) || !(toHz > 0)) return Number.NaN;
  return 1200 * Math.log2(toHz / fromHz);
};

/**
 * Округлить MIDI до ближайшей целой ступени.
 *
 * Отдельная функция, а не `Math.round` в коде: «округлить ноту» — это
 * доменное решение (где-то полутон не имеет смысла), а не деталь реализации.
 */
export const quantizeMidi = (midi: number): number =>
  Number.isFinite(midi) ? Math.round(midi) : Number.NaN;
