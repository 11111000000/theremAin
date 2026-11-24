import type { GridSpec, GridStep, QuantizeResult } from '~/domain/grid/types';

/**
 * Квантование к сетке.
 *
 * Сетка — это не список шагов, а формула: время шага вычисляется по его
 * номеру. Поэтому сетка бесконечна (шаг с отрицательным номером — такой же
 * «настоящий» шаг, как и шаг после конца лупа) и не требует хранения
 * состояния.
 *
 * Музыкальная часть алгоритма — свинг: он сдвигает нечётные шаги вперёд, и
 * из-за этого шаги перестают быть равномерными. Равномерность нужна только
 * для поиска ближайшего шага, а сам свинг — это ровно тот «ша-фу», ради
 * которого его и заводят.
 */

/**
 * Порог «удар на сетке»: |Δ| ≤ 100 мс.
 *
 * Вне окна удар всё равно играется в своём месте (фан-дубль), чтобы не
 * ломать ощущение «я постучал — и вот это прозвучало» (docs/POSTANOVKA.md §8.3).
 */
export const IN_GRID_WINDOW_MS = 100;

/**
 * Резервные значения для вырожденной спецификации.
 *
 * Сетка приходит из интерфейса (BPM — бегунок), поэтому нулевой темп — это не
 * «исключение в программе», а состояние, в котором приложение обязано
 * продолжать работать. Исключение здесь уронило бы весь звуковой контур на
 * пустом месте, поэтому вместо него подставляется правдоподобная сетка:
 * 120 BPM, размер 4/4, шаг 1/16 (проектная сетка по умолчанию, §8.3).
 */
const FALLBACK_BPM = 120;
const FALLBACK_BEATS_PER_BAR = 4;
const FALLBACK_SUBDIVISION = 4;

/**
 * Предел свинга: 0.6 (docs/POSTANOVKA.md §8.3 — «swing 0…0.6»).
 *
 * Свинг больше 0.6 заставил бы нечётный шаг обогнать следующий чётный, и
 * «ближайший шаг» стал бы неоднозначным — сетка перестала бы быть шкалой.
 * При 0.6 пара «длинная-короткая» делит два шага как 1.6 и 0.4 — это
 * предел «ша-фу», после которого пульс перестаёт читаться как пульс.
 */
const MAX_SWING = 0.6;

/** Сколько шагов вокруг грубой оценки проверяется при поиске ближайшего. */
const CANDIDATE_RADIUS = 2;

/** Рабочий темп: неположительный или нечисловой — резервный. */
const sanitizeBpm = (bpm: number): number =>
  Number.isFinite(bpm) && bpm > 0 ? bpm : FALLBACK_BPM;

/** Рабочее число долей в такте: неположительное или нечисловое — резервное. */
const sanitizeBeatsPerBar = (beatsPerBar: number): number =>
  Number.isFinite(beatsPerBar) && beatsPerBar > 0 ? beatsPerBar : FALLBACK_BEATS_PER_BAR;

/** Рабочее подделение: неположительное или нечисловое — резервное. */
const sanitizeSubdivision = (subdivision: number): number =>
  Number.isFinite(subdivision) && subdivision > 0 ? subdivision : FALLBACK_SUBDIVISION;

/** Рабочий свинг: обрезается в 0…1, нечисловой — ноль. */
const sanitizeSwing = (swing: number): number => {
  if (!Number.isFinite(swing)) return 0;
  if (swing <= 0) return 0;
  return swing > MAX_SWING ? MAX_SWING : swing;
};

/** Рабочий сдвиг сетки: нечисловой — ноль. */
const sanitizeOffsetMs = (offsetMs: number): number =>
  Number.isFinite(offsetMs) ? offsetMs : 0;

/**
 * Длительность одного шага сетки в мс.
 *
 * Вырожденные `bpm`/`subdivision` не дают ни NaN, ни деления на ноль: вместо
 * них берётся резервная сетка (см. `FALLBACK_*`).
 */
export const stepDurationMs = (spec: GridSpec): number =>
  60000 / sanitizeBpm(spec.bpm) / sanitizeSubdivision(spec.subdivision);

/**
 * Время шага по его сквозному номеру (с учётом свинга и сдвига сетки).
 *
 * Свинг сдвигает НЕЧЁТНЫЕ шаги (1, 3, 5…) вперёд на `swing * stepDurationMs`;
 * чётные остаются на месте. Из-за этого интервал «чётный → нечётный»
 * удлиняется, а «нечётный → следующий чётный» укорачивается: получается
 * пара «длинная-короткая» (классический «ша-фу»). При `swing = 0.5` пара
 * длиной в два шага делится как 1.5 шага и 0.5 шага.
 *
 * `offsetMs` сдвигает всю сетку целиком: фаза, с которой отсчитываются шаги.
 */
export const stepTimeMs = (spec: GridSpec, stepIndex: number): number => {
  const duration = stepDurationMs(spec);
  const swing = sanitizeSwing(spec.swing);
  const offset = sanitizeOffsetMs(spec.offsetMs);
  const index = Number.isFinite(stepIndex) ? Math.trunc(stepIndex) : 0;
  // Нечётность отрицательных номеров тоже работает: -1 % 2 === -1.
  const shifted = index % 2 !== 0 ? index + swing : index;
  return shifted * duration + offset;
};

/** Координаты шага внутри такта: такт, доля, шаг в доле. */
const buildStep = (spec: GridSpec, index: number, timeMs: number): GridStep => {
  const subdivision = sanitizeSubdivision(spec.subdivision);
  const stepsPerBar = sanitizeBeatsPerBar(spec.beatsPerBar) * subdivision;
  const bar = Math.floor(index / stepsPerBar);
  // Остаток внутри такта считаем со сдвигом, иначе для отрицательных
  // индексов «шаг в доле» вышел бы отрицательным.
  const indexInBar = index - bar * stepsPerBar;
  const beat = Math.floor(indexInBar / subdivision);
  const step = indexInBar - beat * subdivision;
  return { index, timeMs, bar, beat, step };
};

/**
 * Ближайший шаг сетки к моменту времени.
 *
 * Ищется по ВСЕЙ бесконечной сетке: время меньше нуля даёт шаг с
 * отрицательным номером — это не ошибка, а обычная часть шкалы.
 *
 * Шаг выбирается по минимальному |Δ|; при равенстве берётся более ранний шаг,
 * чтобы результат был детерминированным. «Грубая» оценка номера шага
 * (округление частного) указывает лишь на окно поиска: из-за свинга шаги
 * равномерны не все, поэтому проверяются несколько соседей.
 *
 * Нечисловое время — null: у времени нет шага, и подставлять вместо него
 * шаг 0 значит превратить испорченное событие в правдивое попадание.
 */
export const quantizeToStep = (timeMs: number, spec: GridSpec): QuantizeResult | null => {
  if (!Number.isFinite(timeMs)) return null;
  const duration = stepDurationMs(spec);
  const offset = sanitizeOffsetMs(spec.offsetMs);
  const approxIndex = Math.round((timeMs - offset) / duration);

  let bestIndex = approxIndex;
  let bestDelta = 0;
  let bestAbs = Infinity;
  // Кандидаты перебираются по возрастанию номера: при равных расстояниях
  // остаётся более ранний шаг.
  for (let k = 0; k <= 2 * CANDIDATE_RADIUS; k += 1) {
    const candidate = approxIndex - CANDIDATE_RADIUS + k;
    const delta = timeMs - stepTimeMs(spec, candidate);
    const abs = Math.abs(delta);
    if (abs < bestAbs) {
      bestAbs = abs;
      bestIndex = candidate;
      bestDelta = delta;
    }
  }

  const time = stepTimeMs(spec, bestIndex);
  return {
    step: buildStep(spec, bestIndex, time),
    deltaMs: bestDelta,
    inGrid: bestAbs <= IN_GRID_WINDOW_MS,
  };
};
