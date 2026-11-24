/**
 * Оценка уровня шума: тихий фон комнаты, поверх которого работают пороги.
 *
 * Постановка (§8.2): «скользящий порог шума: `max(silenceDb, фон комнаты +
 * 3 дБ)`. Фон оценивается непрерывно, потому что комната меняется».
 *
 * Шум меряется нижним хвостом распределения уровней, а не средним и не
 * минимумом:
 *  - среднее задирает удар (громкий кадр тянет среднее вверх, порог
 *    «уезжает» и следующий удар не слышен);
 *  - минимум задирает тишину (в паузе между ударами минимум — это не шум, а
 *    провал, и порог опускается до уровня, где начинается дыхание).
 *
 * Нижний хвост (20 % замеров) — это и есть «фон комнаты»: и тише его всё
 * равно не бывает, а громче — уже не фон.
 *
 * В оценку попадают только ТИХИЕ кадры (см. `onsetDetector.ts`): громкий кадр
 * — это удар, а не фон, и в плотной игре таких кадров большинство.
 *
 * Функции чистые: история замеров на входе, число на выходе.
 */

/** Замер уровня в дБ с меткой времени. */
export type NoiseSample = {
  readonly atMs: number;
  readonly db: number;
};

/**
 * Доля замеров, которые считаются «шумом».
 *
 * 0.2 — пятая часть самых тихих замеров. Слишком мало — порог прилипает к
 * единичным провалам; слишком много — в шум попадают уже удары.
 */
export const NOISE_PERCENTILE = 0.2;

/**
 * Окно скользящей оценки шума, мс.
 *
 * Секунда — компромисс: шум комнаты меняется медленно (кондиционер, трафик),
 * но и за секунду его оценка должна устаревать не слишком быстро.
 */
export const NOISE_WINDOW_MS = 1000;

/**
 * Уровень шума в дБ; null — оценивать нечего.
 *
 * Нечисловые и «бесконечные» уровни (полная тишина) в оценку не попадают:
 * тишина — это не фон, а отсутствие сигнала.
 */
export const estimateNoiseFloorDb = (samples: readonly NoiseSample[]): number | null => {
  const levels: number[] = [];
  for (const sample of samples) {
    if (!Number.isFinite(sample.db)) continue;
    levels.push(sample.db);
  }
  if (levels.length === 0) return null;
  levels.sort((a, b) => a - b);
  const index = Math.min(
    levels.length - 1,
    Math.max(0, Math.floor(NOISE_PERCENTILE * (levels.length - 1))),
  );
  return levels[index] ?? null;
};

/**
 * Отбросить замеры старше окна.
 *
 * Оценка шума скользящая: старые замеры описывают комнату в прошлом.
 */
export const recentNoiseSamples = (
  samples: readonly NoiseSample[],
  nowMs: number,
  windowMs: number = NOISE_WINDOW_MS,
): readonly NoiseSample[] => {
  if (!Number.isFinite(nowMs) || !Number.isFinite(windowMs) || windowMs <= 0) return [];
  const boundary = nowMs - windowMs;
  return samples.filter((sample) => sample.atMs > boundary);
};
