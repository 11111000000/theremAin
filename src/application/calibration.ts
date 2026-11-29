/**
 * Калибровка диапазона высоты: хранение выбранного диапазона.
 *
 * Хранилище — localStorage (presentation о хранилище не знает, домену оно
 * запрещено). Чтение недоверчивое: битая запись — это «не калибровано»,
 * а не падение приложения.
 */

import {
  CALIBRATION_CEILING_HZ,
  CALIBRATION_FLOOR_HZ,
} from '~/domain/audio/calibration';
import type { PitchRange } from '~/domain/audio/calibration';

const KEY = 'theremain.pitchRange.v1';

/** Привести запись к валидному диапазону; null — запись битая. */
const sanitizeRange = (raw: unknown): PitchRange | null => {
  if (typeof raw !== 'object' || raw === null) return null;
  const { minHz, maxHz } = raw as { minHz?: unknown; maxHz?: unknown };
  if (typeof minHz !== 'number' || typeof maxHz !== 'number') return null;
  if (!Number.isFinite(minHz) || !Number.isFinite(maxHz)) return null;
  if (minHz < CALIBRATION_FLOOR_HZ || maxHz > CALIBRATION_CEILING_HZ) return null;
  if (minHz >= maxHz) return null;
  return { minHz, maxHz };
};

/** Калиброванный диапазон или null (не калибровано). */
export const loadPitchRange = (): PitchRange | null => {
  try {
    const raw = globalThis.localStorage?.getItem(KEY);
    if (raw === null || raw === undefined) return null;
    return sanitizeRange(JSON.parse(raw) as unknown);
  } catch {
    return null;
  }
};

/** Запомнить диапазон. */
export const savePitchRange = (range: PitchRange): void => {
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify(range));
  } catch {
    /* хранилище недоступно: калибровка просто не переживёт перезагрузку */
  }
};

/** Забыть диапазон (вернуться к штатному 150…2500 Гц). */
export const clearPitchRange = (): void => {
  try {
    globalThis.localStorage?.removeItem(KEY);
  } catch {
    /* ничего не сделать — как и при записи */
  }
};
