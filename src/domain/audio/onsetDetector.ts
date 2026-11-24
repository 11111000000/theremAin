/**
 * Детектор ударов: кадр уровня (LevelFrame) → событие удара (OnsetEvent).
 *
 * Постановка: docs/POSTANOVKA.md §8.2 (нащёкивание → ритм). Пороги и
 * классификация перенесены из wavecode (`ui/src/domain/audio/transient.ts`:
 * `DEFAULT_TRANSIENT_TUNE`, `classifyOnset`), но флюкс считается не по
 * соседнему кадру, а относительно уровня `windowMs` назад: соседние кадры
 * приходят неравномерно, и разница между ними скачет вместе с частотой
 * опроса.
 *
 * Чистые функции: состояние возвращается наружу, время приходит аргументом
 * (мс аудио-часов сценария).
 */

import type { LevelFrame, OnsetEvent, OnsetKind } from '~/domain/audio/types';

/** Пороги детектора ударов. */
export type OnsetDetectorTune = {
  /** порог всплеска уровня в дБ. */
  readonly rmsFluxDb: number;
  /** минимальный интервал между ударами. */
  readonly minTransMs: number;
  readonly centroidLowHz: number;
  readonly centroidHighHz: number;
  /** абсолютный порог тишины. */
  readonly silenceDb: number;
  /** запас над порогом срабатывания. */
  readonly marginDb: number;
  /** окно, в котором считается изменение уровня. */
  readonly windowMs: number;
};

/**
 * Стартовые пороги — из wavecode (`transient.ts:DEFAULT_TRANSIENT_TUNE`).
 * Рефрактер 120 мс вместо 50: палец, стукнувший по столу, даёт двойной
 * фронт; 120 мс убирают «дребезг», но не съедают быстрые шестнадцатые
 * (docs/POSTANOVKA.md §8.2).
 */
export const DEFAULT_ONSET_TUNE: OnsetDetectorTune = {
  rmsFluxDb: 6,
  minTransMs: 120,
  centroidLowHz: 200,
  centroidHighHz: 2000,
  silenceDb: -55,
  marginDb: 3,
  windowMs: 300,
};

/** Замер уровня: дБ и метка времени. */
export type LevelSample = {
  readonly atMs: number;
  readonly db: number;
};

/** Состояние детектора ударов. */
export type OnsetDetectorState = {
  /** История замеров: по ней ищется «уровень windowMs назад». */
  readonly history: readonly LevelSample[];
  /** Метка последнего сработавшего удара (рефрактер). */
  readonly lastOnsetMs: number | null;
};

export const initialOnsetDetectorState = (): OnsetDetectorState => ({
  history: [],
  lastOnsetMs: null,
});

/** Результат обработки одного кадра уровня. */
export type OnsetUpdate = {
  readonly state: OnsetDetectorState;
  readonly onset: OnsetEvent | null;
};

/**
 * Уровень в дБ. rms = 0 — тишина, это минус бесконечность, а не «-200 дБ»:
 * разница между тишиной и очень тихим звуком должна оставаться разницей.
 */
const rmsToDb = (rms: number): number => (rms > 0 ? 20 * Math.log10(rms) : Number.NEGATIVE_INFINITY);

const clamp01 = (value: number): number => (value < 0 ? 0 : value > 1 ? 1 : value);

/**
 * «Короткий» удар физически не успевает набрать громкость, поэтому и
 * очень короткий, и просто слабый удар ловятся одним порогом силы: ниже
 * него это не барабан, а «клик» (тихий тап, шорох ткани).
 */
const CLICK_STRENGTH = 0.3;

/** Запас флюкса, при котором уверенность в ударе становится полной. */
const CONFIDENCE_SPAN_DB = 12;

/**
 * Сила удара: насколько уровень поднялся над порогом тишины.
 * 0 — на пороге тишины, 1 — полная громкость.
 */
const hitStrength = (db: number, silenceDb: number): number => {
  if (db === Number.NEGATIVE_INFINITY) return 0;
  const span = -silenceDb;
  if (span <= 0) return 0;
  return clamp01((db - silenceDb) / span);
};

/**
 * Классификация удара.
 *
 * По спектру: ниже `centroidLowHz` — kick, выше `centroidHighHz` — hat,
 * между — snare. Слабый (и потому короткий) удар — click, тембр у него
 * ничего не значит.
 */
const classifyOnset = (
  centroidHz: number,
  strength: number,
  tune: OnsetDetectorTune,
): OnsetKind => {
  if (strength < CLICK_STRENGTH) return 'click';
  if (centroidHz < tune.centroidLowHz) return 'kick';
  if (centroidHz > tune.centroidHighHz) return 'hat';
  return 'snare';
};

/** Разница уровней в дБ с корректной обработкой тишины. */
const dbDelta = (fromDb: number, toDb: number): number => {
  if (fromDb === Number.NEGATIVE_INFINITY && toDb === Number.NEGATIVE_INFINITY) return 0;
  if (fromDb === Number.NEGATIVE_INFINITY) return Number.POSITIVE_INFINITY;
  if (toDb === Number.NEGATIVE_INFINITY) return Number.NEGATIVE_INFINITY;
  return toDb - fromDb;
};

/**
 * Отбор истории: оставляем опорный замер (новейший на границе окна или до
 * неё) и все замеры новее границы. Так история не растёт бесконечно, а
 * опорный уровень всегда есть.
 */
const splitHistory = (
  history: readonly LevelSample[],
  boundaryMs: number,
): { readonly kept: readonly LevelSample[]; readonly reference: LevelSample | undefined } => {
  let cut = 0;
  for (let i = 0; i < history.length; i += 1) {
    const sample = history[i];
    if (sample === undefined || sample.atMs > boundaryMs) break;
    cut = i + 1;
  }
  const older = cut > 0 ? history[cut - 1] : undefined;
  const newer = history.slice(cut);
  const kept = older !== undefined ? [older, ...newer] : newer;
  return { kept, reference: older ?? kept[0] };
};

/**
 * Обработка одного кадра уровня.
 *
 * Флюкс — рост уровня относительно уровня, зафиксированного `windowMs` назад.
 * Удар срабатывает, когда флюкс не меньше `rmsFluxDb + marginDb`, текущий
 * уровень не тише `silenceDb`, а с прошлого удара прошло не меньше
 * `minTransMs`.
 */
export const feedOnsetFrame = (
  frame: LevelFrame,
  state: OnsetDetectorState,
  tune: OnsetDetectorTune = DEFAULT_ONSET_TUNE,
): OnsetUpdate => {
  const nowMs = frame.timestampMs;
  const db = rmsToDb(frame.rms);
  const { kept, reference } = splitHistory(state.history, nowMs - tune.windowMs);
  const fluxDb = reference === undefined ? 0 : dbDelta(reference.db, db);
  const history = [...kept, { atMs: nowMs, db }];

  const silent = db < tune.silenceDb;
  const thresholdDb = tune.rmsFluxDb + tune.marginDb;
  const fluxOk = fluxDb >= thresholdDb;
  const refractoryOk = state.lastOnsetMs === null
    || nowMs - state.lastOnsetMs >= tune.minTransMs;

  if (silent || !fluxOk || !refractoryOk) {
    return { state: { history, lastOnsetMs: state.lastOnsetMs }, onset: null };
  }

  const strength = hitStrength(db, tune.silenceDb);
  const onset: OnsetEvent = {
    atMs: nowMs,
    strength,
    kind: classifyOnset(frame.centroidHz, strength, tune),
    confidence: clamp01((fluxDb - thresholdDb) / CONFIDENCE_SPAN_DB),
  };
  return { state: { history, lastOnsetMs: nowMs }, onset };
};
