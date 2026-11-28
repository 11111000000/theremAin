/**
 * Общие тексты ритма для индикатора и оверлея.
 *
 * Один словарь вердиктов на весь интерфейс: если индикатор скажет «точно»,
 * а оверлей — «tight», человек решит, что это два разных измерения.
 */

/** Максимальная средняя ошибка, которая ещё «мс»: дальше — «с». */
const MILLISECONDS_LIMIT = 999;

/** Словарь вердиктов: домен говорит по-английски, человек — по-русски. */
const VERDICT_TEXT: Record<string, string> = {
  tight: 'точно',
  early: 'раньше',
  late: 'позже',
  off: 'мимо',
};

/** Вердикт удара: слово + величина смещения. */
export const hitTextOf = (hit: { readonly verdict: string; readonly deltaMs: number } | null): string => {
  if (hit === null) return '';
  const word = VERDICT_TEXT[hit.verdict] ?? 'мимо';
  const abs = Math.abs(hit.deltaMs);
  if (!Number.isFinite(abs)) return word;
  return `${word} ${Math.round(abs)} мс`;
};

/** Отчёт по серии ударов: попадания и средняя ошибка. */
export const reportTextOf = (report: {
  readonly hits: number;
  readonly total: number;
  readonly meanAbsDeltaMs: number;
}): string => {
  if (report.total === 0) return 'ударов пока нет';
  const mean = Math.min(Math.round(report.meanAbsDeltaMs), MILLISECONDS_LIMIT);
  return `в ритме ${report.hits}/${report.total} · ошибка ${mean} мс`;
};
