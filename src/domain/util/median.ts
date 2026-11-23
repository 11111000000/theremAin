/**
 * Медиана и скользящее окно.
 *
 * Медиана нужна перед фильтром 1 €: она убирает редкие выбросы (один
 * неверно распознанный кадр высоты) без задержки, которую дало бы среднее.
 */

/** Медиана массива. Нечётная длина — средний элемент, чётная — среднее двух. */
export const median = (values: readonly number[]): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const middle = sorted[mid];
  if (middle === undefined) return 0;
  if (sorted.length % 2 === 1) return middle;
  const lower = sorted[mid - 1];
  if (lower === undefined) return middle;
  return (lower + middle) / 2;
};

/**
 * Медиана последних `size` значений истории. Если история короче окна —
 * берётся вся. Значения вне окна игнорируются.
 */
export const medianWindow = (history: readonly number[], size: number): number => {
  if (size <= 0 || history.length === 0) return 0;
  const slice = history.length <= size ? history : history.slice(history.length - size);
  return median(slice);
};
