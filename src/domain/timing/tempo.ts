import { median } from '~/domain/util/median';
import type { TempoEstimate } from '~/domain/timing/types';

export type { TempoEstimate };

/**
 * Оценка темпа по нажатиям.
 *
 * Темп адаптивный и «ленивый»: по последним нажатиям, медианой интервалов.
 * Медиана вместо среднего — потому что одиночный промах (залипший палец,
 * случайный стук) не должен дёргать темп (docs/POSTANOVKA.md §8.3).
 */

/**
 * Сколько последних интервалов учитывать по умолчанию.
 *
 * Восемь интервалов — это девять нажатий подряд: §8.3 говорила «по последним
 * 8 ударам», но интервалов между восемью ударами семь, а восемь интервалов
 * дают медиане на одну точку больше и ровнее пульс.
 */
export const DEFAULT_TEMPO_WINDOW = 8;

/**
 * Ниже этого интервала — дребезг: один удар дал два фронта, и два «нажатия»
 * оказались на расстоянии в несколько миллисекунд.
 *
 * Порог 100 мс, а не 150: детектор ударов не ловит два удара ближе 120 мс
 * (рефрактер, §8.2), поэтому интервал 125 мс (шестнадцатая при 120 BPM) —
 * законный ритм, а отбраковывать его порогом 150 мс значило бы терять
 * быстрые темпа целиком.
 */
export const MIN_INTERVAL_MS = 100;

/**
 * Выше этого интервала нажатия настолько редки, что это уже не темп.
 * Верхняя граница нужна и для устойчивости медианы.
 */
export const MAX_INTERVAL_MS = 2000;

/**
 * Темп по серии нажатий.
 *
 * Порядок работы:
 *  1. Из соседних нажатий считаются интервалы — «все рассмотренные».
 *  2. Интервалы вне 100…2000 мс отбраковываются (дребезг, случайные паузы).
 *     Отрицательный интервал (нажатия не по возрастанию) отбраковывается тем
 *     же правилом — это не ритм, а ошибка порядка событий.
 *  3. Уверенность — доля принятых интервалов от всех рассмотренных: она
 *     показывает, насколько нажатия похожи на ровный пульс. Уверенность —
 *     свойство ДАННЫХ, а не окна: пустое окно не делает данные менее ровными,
 *     поэтому при `windowSize ≤ 0` уверенность остаётся прежней.
 *  4. Для оценки темпа берутся последние `windowSize` ПРИНЯТЫХ интервалов:
 *     окно ограничивает влияние старых нажатий, когда темп меняется.
 *
 * `windowSize` по умолчанию — 8. Нечисловое значение окна трактуется как
 * умолчание; `windowSize ≤ 0` — данных для оценки нет (bpm = null).
 */
export const estimateTempo = (
  tapTimesMs: readonly number[],
  windowSize: number = DEFAULT_TEMPO_WINDOW,
): TempoEstimate => {
  const size = Number.isFinite(windowSize) ? Math.floor(windowSize) : DEFAULT_TEMPO_WINDOW;

  const considered: number[] = [];
  for (let i = 1; i < tapTimesMs.length; i += 1) {
    const previous = tapTimesMs[i - 1];
    const current = tapTimesMs[i];
    if (previous === undefined || current === undefined) continue;
    considered.push(current - previous);
  }

  const accepted = considered.filter(
    (interval) => interval >= MIN_INTERVAL_MS && interval <= MAX_INTERVAL_MS,
  );

  const confidence =
    considered.length > 0
      ? Math.min(1, Math.max(0, accepted.length / considered.length))
      : 0;

  if (size <= 0) {
    return { bpm: null, intervalsMs: [], confidence };
  }

  const windowed = accepted.slice(-size);
  if (windowed.length === 0) {
    return { bpm: null, intervalsMs: windowed, confidence };
  }

  return {
    bpm: 60000 / median(windowed),
    intervalsMs: windowed,
    confidence,
  };
};
