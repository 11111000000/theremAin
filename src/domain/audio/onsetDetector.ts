/**
 * Детектор ударов: кадр уровня (LevelFrame) → событие удара (OnsetEvent).
 *
 * Постановка: docs/POSTANOVKA.md §8.2 (нащёкивание → ритм).
 *
 * Флюкс считается по СОСЕДНИМ кадрам — так же, как в wavecode
 * (`ui/src/domain/audio/transient.ts:271`: `fluxDb = rmsDb - prevRmsDb`).
 * Почему именно соседние кадры:
 *
 *  - Опорный замер «N мс назад» (так было в первой версии этого файла)
 *    попадает на хвост предыдущего удара. При интервале ударов 150 мс и
 *    окне 300 мс опорный замер — это пик предыдущего удара, флюкс ≈ 0, и
 *    удары теряются (2 из 8). При интервале 500 мс и длинном затухании
 *    наоборот опорный замер приходится на крутой спад, а текущий — на пик,
 *    и флюкс положителен на спаде: 17 срабатываний на 8 ударов.
 *  - По соседним кадрам на атаке флюкс равен +28 дБ (фон −34 дБ → пик
 *    −6 дБ за один кадр 20 мс), а на затухании отрицателен (−1.7 дБ за
 *    кадр). Значит схема одновременно и ловит быстрые удары, и не срабатывает
 *    на спаде.
 *
 * Порог флюкса — ровно `rmsFluxDb` (6 дБ, §8.2). Запас сверх порога не
 * предусмотрен: 6 + 3 дБ съедали слабые удары.
 *
 * Порог тишины скользящий: `max(silenceDb, фон комнаты + 3 дБ)` — фон
 * меряется нижним хвостом распределения уровней (`noiseFloor.ts`), а не
 * средним: среднее задирает удар и порог «уезжает».
 *
 * Чистые функции: состояние возвращается наружу, время приходит аргументом
 * (мс аудио-часов сценария).
 */

import {
  NOISE_WINDOW_MS,
  estimateNoiseFloorDb,
  recentNoiseSamples,
} from '~/domain/audio/noiseFloor';
import type { NoiseSample } from '~/domain/audio/noiseFloor';
import type { LevelFrame, OnsetEvent, OnsetKind } from '~/domain/audio/types';

/** Пороги детектора ударов. */
export type OnsetDetectorTune = {
  /** Порог всплеска уровня в дБ: флюкс по соседнему кадру. */
  readonly rmsFluxDb: number;
  /** Рефрактер: минимальный интервал между ударами, мс. */
  readonly minTransMs: number;
  /** Центроид ниже этой частоты — kick. */
  readonly centroidLowHz: number;
  /** Центроид выше этой частоты — hat. */
  readonly centroidHighHz: number;
  /** Абсолютный порог тишины, дБ. */
  readonly silenceDb: number;
  /** Окно совпадения со «своим» звуком приложения, мс (±). */
  readonly selfWindowMs: number;
  /** Допуск совпадения со «своим» звуком по спектру, Гц (±). */
  readonly selfCentroidToleranceHz: number;
};

/**
 * Стартовые пороги — из wavecode (`transient.ts:DEFAULT_TRANSIENT_TUNE`),
 * рефрактер 120 мс вместо 50 (docs/POSTANOVKA.md §8.2): палец, стукнувший
 * по столу, даёт двойной фронт; 120 мс убирают «дребезг», но не съедают
 * быстрые шестнадцатые.
 */
export const DEFAULT_ONSET_TUNE: OnsetDetectorTune = {
  rmsFluxDb: 6,
  minTransMs: 120,
  centroidLowHz: 200,
  centroidHighHz: 2000,
  silenceDb: -55,
  selfWindowMs: 25,
  selfCentroidToleranceHz: 250,
};

/**
 * «Свой» звук: событие, которое воспроизвело приложение. Удар микрофона,
 * совпавший с ним по времени и спектру, в ритм не попадает (§8.2).
 */
export type SelfSound = {
  /** Момент, когда звук ожидается в микрофоне, мс аудио-часов сценария. */
  readonly atMs: number;
  /** Спектральный центроид звука приложения, Гц. */
  readonly centroidHz: number;
};

/** Состояние детектора ударов. */
export type OnsetDetectorState = {
  /** Уровень предыдущего кадра, дБ: база флюкса. null — предыдущего кадра не было. */
  readonly prevDb: number | null;
  /** Метка последнего сработавшего удара (рефрактер). */
  readonly lastOnsetMs: number | null;
  /** История замеров уровня в окне оценки фона комнаты. */
  readonly history: readonly NoiseSample[];
  /** Оценка фона, заданная калибровкой (null — оценивать по ходу работы). */
  readonly noiseFloorDb: number | null;
  /** Отмеченные звуки приложения — кандидаты на «свой» удар. */
  readonly selfSounds: readonly SelfSound[];
};

/**
 * Начальное состояние детектора.
 *
 * `noiseFloorDb` — уровень фона, измеренный калибровкой (2 секунды тишины
 * на старте). Пока скользящей оценки не набралось, он и есть порог шума;
 * дальше шум меряется по последней секунде работы.
 */
export const initialOnsetDetectorState = (
  noiseFloorDb?: number | null,
): OnsetDetectorState => ({
  prevDb: null,
  lastOnsetMs: null,
  history: [],
  noiseFloorDb: noiseFloorDb ?? null,
  selfSounds: [],
});

/**
 * Отметить звук, воспроизведённый приложением.
 *
 * Вызывается инфраструктурой в момент, когда приложение отдаёт звук:
 * детектор сверяет его с услышанным ударом и, если совпадение есть, помечает
 * удар как `self` — в ритм он не попадает.
 */
export const noteSelfSound = (
  state: OnsetDetectorState,
  sound: SelfSound,
): OnsetDetectorState => ({
  ...state,
  selfSounds: [
    ...state.selfSounds.filter((known) => known.atMs > sound.atMs - SELF_SOUND_RETENTION_MS),
    sound,
  ],
});

/** Результат обработки одного кадра уровня. */
export type OnsetUpdate = {
  readonly state: OnsetDetectorState;
  /** Удар пользователя (в ритм). */
  readonly onset: OnsetEvent | null;
  /** Удар приложения — в ритм не попадает. */
  readonly self: OnsetEvent | null;
};

/**
 * Насколько порог шума выше фона комнаты, дБ (§8.2: «3 дБ над измеренным
 * фоном комнаты»).
 */
const NOISE_HEADROOM_DB = 3;

/**
 * Сколько замеров нужно, чтобы поверить скользящей оценке фона.
 *
 * Меньше пяти — оценка строится на одном-двух кадрах, и порог прыгает между
 * кадрами: то тише, то громче удара.
 */
const MIN_NOISE_SAMPLES = 5;

/**
 * Погрешность сравнения с порогом флюкса, дБ.
 *
 * Всплеск «ровно в 6 дБ» считается через логарифмы, и на границе округление
 * даёт 5.999999999999998 — такой всплеск должен сработать.
 */
const FLUX_EPSILON_DB = 1e-9;

/** Запас флюкса, при котором уверенность в ударе становится полной. */
const CONFIDENCE_SPAN_DB = 12;

/**
 * Сколько живёт отметка о «своём» звуке, мс.
 *
 * Дольше не нужно: совпадение ищется в окне ±`selfWindowMs`, а удержание
 * длиннее нужно лишь для запаса на акустическую задержку микрофона.
 */
const SELF_SOUND_RETENTION_MS = 2000;

/**
 * Уровень в дБ. rms = 0 — тишина, это минус бесконечность, а не «-200 дБ»:
 * разница между тишиной и очень тихим звуком должна оставаться разницей.
 */
const rmsToDb = (rms: number): number => (rms > 0 ? 20 * Math.log10(rms) : Number.NEGATIVE_INFINITY);

const clamp01 = (value: number): number => (value < 0 ? 0 : value > 1 ? 1 : value);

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
 * Классификация удара — строго по спектру (§8.2, wavecode
 * `transient.ts:159`): ниже `centroidLowHz` — kick, выше `centroidHighHz` —
 * hat, между — snare ниже середины и click выше неё.
 *
 * Сила удара на классификацию не влияет: короткий тихий удар — это всё
 * равно kick, а не click. Click — это тембр (центроид выше середины), а не
 * громкость.
 */
const classifyOnset = (centroidHz: number, tune: OnsetDetectorTune): OnsetKind => {
  if (centroidHz < tune.centroidLowHz) return 'kick';
  if (centroidHz > tune.centroidHighHz) return 'hat';
  const mid = (tune.centroidLowHz + tune.centroidHighHz) / 2;
  return centroidHz < mid ? 'snare' : 'click';
};

/** Совпадает ли удар с отмеченным звуком приложения (время и спектр). */
const matchesSelfSound = (
  atMs: number,
  centroidHz: number,
  sounds: readonly SelfSound[],
  tune: OnsetDetectorTune,
): boolean =>
  sounds.some(
    (sound) =>
      Math.abs(atMs - sound.atMs) <= tune.selfWindowMs
      && Math.abs(centroidHz - sound.centroidHz) <= tune.selfCentroidToleranceHz,
  );

/**
 * Обработка одного кадра уровня.
 *
 * Удар срабатывает, когда одновременно:
 *  - флюкс по соседнему кадру не меньше `rmsFluxDb`;
 *  - уровень кадра не ниже скользящего порога тишины;
 *  - с прошлого удара прошло не меньше `minTransMs`.
 */
export const feedOnsetFrame = (
  frame: LevelFrame,
  state: OnsetDetectorState,
  tune: OnsetDetectorTune = DEFAULT_ONSET_TUNE,
): OnsetUpdate => {
  const nowMs = frame.timestampMs;
  const db = rmsToDb(frame.rms);

  // Фон комнаты: скользящая оценка по последней секунде. Пока замеров мало,
  // порог шума берётся из калибровки, а если её нет — из абсолютного
  // порога тишины.
  const recent = recentNoiseSamples(state.history, nowMs, NOISE_WINDOW_MS);
  const measured = recent.length >= MIN_NOISE_SAMPLES ? estimateNoiseFloorDb(recent) : null;
  const floorDb = measured ?? state.noiseFloorDb;
  const thresholdDb = floorDb === null || !Number.isFinite(floorDb)
    ? tune.silenceDb
    : Math.max(tune.silenceDb, floorDb + NOISE_HEADROOM_DB);

  // Флюкс по соседнему кадру. Цифровая тишина (−∞) не несёт информации об
  // уровне, поэтому опорой для неё служит порог тишины: иначе всплеск из
  // тишины даёт +∞ и шум после паузы становится ударом.
  const referenceDb = state.prevDb === null
    ? null
    : state.prevDb === Number.NEGATIVE_INFINITY
      ? thresholdDb
      : state.prevDb;
  const fluxDb = referenceDb === null ? 0 : db - referenceDb;

  const quiet = db < thresholdDb;
  const fluxOk = fluxDb >= tune.rmsFluxDb - FLUX_EPSILON_DB;
  const refractoryOk = state.lastOnsetMs === null
    || nowMs - state.lastOnsetMs >= tune.minTransMs;

  // Уровень предыдущего кадра обновляется ВСЕГДА, даже если кадр признан
  // «тихим»: иначе после паузы опорой станет тишина, всплеск даст +∞, и
  // ударом окажется шум комнаты (ошибка wavecode).
  const history = Number.isFinite(db) ? [...recent, { atMs: nowMs, db }] : recent;
  const base: OnsetDetectorState = { ...state, prevDb: db, history };

  if (quiet || !fluxOk || !refractoryOk) {
    return { state: base, onset: null, self: null };
  }

  const event: OnsetEvent = {
    atMs: nowMs,
    strength: hitStrength(db, tune.silenceDb),
    kind: classifyOnset(frame.centroidHz, tune),
    confidence: clamp01((fluxDb - tune.rmsFluxDb) / CONFIDENCE_SPAN_DB),
  };

  // Звук приложения: удар услышан, но в ритм он не идёт.
  if (matchesSelfSound(nowMs, frame.centroidHz, state.selfSounds, tune)) {
    return {
      state: { ...base, lastOnsetMs: nowMs },
      onset: null,
      self: { ...event, kind: 'self' },
    };
  }

  return { state: { ...base, lastOnsetMs: nowMs }, onset: event, self: null };
};
