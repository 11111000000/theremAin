import type { ScaleKind, ScaleSetting } from '~/domain/audio/scale';

/**
 * Хранение и живая настройка лада («всегда в лад», IDEAS §1).
 *
 * Холдер — изменяемая настройка, которую адаптер читает на каждом кадре
 * высоты: переключение в интерфейсе действует сразу, без пересоздания
 * реестра и перезапуска микрофона. Выбор переживает перезагрузку
 * (localStorage, как у калибровки); битая запись — «свободно».
 */

const KEY = 'theremain.scale.v1';

/**
 * Дефолт — пентатоника: новичок «не может сыграть плохо», задача термина —
 * всегда гармонично. Свободный режим — осознанный выбор игрока.
 */
export const DEFAULT_SCALE: ScaleSetting = { kind: 'pentatonic', tonic: 0 };

const KINDS: readonly ScaleKind[] = ['free', 'chromatic', 'pentatonic', 'major', 'minor'];

const sanitize = (raw: unknown): ScaleSetting | null => {
  if (typeof raw !== 'object' || raw === null) return null;
  const { kind, tonic } = raw as { kind?: unknown; tonic?: unknown };
  if (typeof kind !== 'string' || !KINDS.includes(kind as ScaleKind)) return null;
  if (typeof tonic !== 'number' || !Number.isFinite(tonic) || tonic < 0 || tonic > 11) {
    return null;
  }
  return { kind: kind as ScaleKind, tonic: Math.trunc(tonic) };
};

export const loadScaleSetting = (): ScaleSetting => {
  try {
    const raw = globalThis.localStorage?.getItem(KEY);
    if (raw === null || raw === undefined) return DEFAULT_SCALE;
    return sanitize(JSON.parse(raw) as unknown) ?? DEFAULT_SCALE;
  } catch {
    return DEFAULT_SCALE;
  }
};

export const saveScaleSetting = (setting: ScaleSetting): void => {
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify(setting));
  } catch {
    /* хранилище недоступно: выбор не переживёт перезагрузку */
  }
};

export type ScaleHolder = {
  readonly get: () => ScaleSetting;
  readonly set: (setting: ScaleSetting) => void;
};

/** Холдер настройки: создаётся один раз, читается адаптером каждый кадр. */
export const createScaleHolder = (initial: ScaleSetting): ScaleHolder => {
  let current: ScaleSetting = initial;
  return {
    get: () => current,
    set: (setting) => {
      current = setting;
    },
  };
};
