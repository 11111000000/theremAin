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
 * Фон комнаты меряется ТОЛЬКО по тихим кадрам: громкий кадр — это удар, а не
 * фон, и в плотной игре таких кадров большинство. Тогда оценка не ползёт
 * вверх вместе с собственной игрой и замирает на последнем надёжном
 * значении, пока сигнал не вернётся к тишине.
 *
 * Рефрактер считается по времени между КАДРАМИ, а не по времени удара: удар
 * виден только в первом кадре после него, поэтому момент удара известен с
 * точностью до интервала между кадрами. Без поправки на этот интервал
 * рефрактер съедал бы шестнадцатые при 60 Гц (интервал 125 мс выглядел бы
 * как 108 мс — и второй удар пропадал).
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
import type { SelfSound } from '~/domain/bus/types';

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
 * Взлёт, который считается настоящим ударом независимо от порога шума, дБ.
 *
 * Возвращение шума комнаты после паузы — это +6 дБ; щелчок, хлопок или
 * стук — это 15…40 дБ за один кадр. Порог стоит выше шести: между ними
 * лежит «умеренный» выброс, который в шумной комнате действительно может
 * оказаться шумом.
 */
export const SHARP_FLUX_DB = 18;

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
 *
 * Форма — общая с контрактом шины (`~/domain/bus/types`): источник и
 * приложение должны говорить об одном и том же звуке одинаково.
 */
export type { SelfSound } from '~/domain/bus/types';

/** Состояние детектора ударов. */
export type OnsetDetectorState = {
  /** Уровень предыдущего кадра, дБ: база флюкса. null — предыдущего кадра не было. */
  readonly prevDb: number | null;
  /** Метка предыдущего кадра, мс: по ней считается задержка детекта. */
  readonly prevFrameMs: number | null;
  /** Метка последнего сработавшего удара (рефрактер). */
  readonly lastOnsetMs: number | null;
  /** История замеров уровня в окне оценки фона комнаты (только тихие кадры). */
  readonly history: readonly NoiseSample[];
  /**
   * Текущая оценка фона комнаты, дБ.
   *
   * null — оценки ещё нет. Значение НЕ обнуляется, когда тихих кадров не
   * хватает: в плотной игре фона не видно, и последнее надёжное значение
   * лучше, чем откат к абсолютному порогу тишины.
   */
  readonly noiseFloorDb: number | null;
  /** Отмеченные звуки приложения — кандидаты на «свой» удар. */
  readonly selfSounds: readonly SelfSound[];
};

/**
 * Начальное состояние детектора.
 *
 * `noiseFloorDb` — начальная оценка фона (её можно задать заранее, например
 * по ручной калибровке). Дальше фон меряется сам: по нижнему хвосту
 * распределения ТИХИХ кадров за последнюю секунду. Калибровки «2 секунды
 * тишины на старте» нет — фон комнаты меняется, а ждать две секунды тишины
 * перед началом игры невозможно.
 *
 * Нечисло (NaN, ±∞) — не оценка фона, а мусор: он молча уехал бы в состояние
 * и в порог (там он откатывается на порог тишины), но в отчёте выглядел бы
 * как измерение. Поэтому такое значение отбрасывается.
 */
export const initialOnsetDetectorState = (
  noiseFloorDb?: number | null,
): OnsetDetectorState => ({
  prevDb: null,
  prevFrameMs: null,
  lastOnsetMs: null,
  history: [],
  noiseFloorDb: noiseFloorDb === undefined || noiseFloorDb === null
    || !Number.isFinite(noiseFloorDb)
    ? null
    : noiseFloorDb,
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
 * Как долго сигнал должен быть без ударов, чтобы порог шума мог подняться.
 *
 * Пока идут удары, громкий кадр — это удар, а не комната: поднимать по нему
 * порог нельзя, иначе порог поплывёт вместе с собственной игрой (и тихие
 * удары начнут теряться). А вот ровный гул без ударов — это и есть «комната
 * стала громче», и вот тогда порогу разрешено подняться.
 */
const FLOOR_RISE_GUARD_MS = 1500;

/**
 * Погрешность сравнения с порогом флюкса, дБ.
 *
 * Всплеск «ровно в 6 дБ» считается через логарифмы, и на границе округление
 * даёт 5.999999999999998 — такой всплеск должен сработать.
 */
const FLUX_EPSILON_DB = 1e-9;

/**
 * Погрешность сравнения с рефрактером, мс.
 *
 * Поправка на задержку детекта складывается из дробей, и на границе сравнение
 * может упасть на тысячные доли миллисекунды.
 */
const REFRACTORY_EPSILON_MS = 1e-6;

/**
 * Потолок поправки на задержку детекта, мс.
 *
 * Задержка не бывает длиннее полукадра: если между кадрами прошла пауза
 * (вкладка была в фоне, сборщик мусора встал), кадр не имеет права
 * «простить» себе полсекунды и пропустить удар.
 */
const MAX_DETECT_LAG_MS = 50;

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
  sounds.some((sound) => {
    if (Math.abs(atMs - sound.atMs) > tune.selfWindowMs) return false;
    // Широкополосный звук (наш барабан) сверяем только по времени: спектр
    // хлопка, услышанного из колонок, не обязан совпасть с нашим.
    if (sound.broadband === true) return true;
    return Math.abs(centroidHz - sound.centroidHz) <= tune.selfCentroidToleranceHz;
  });

/**
 * Обработка одного кадра уровня.
 *
 * Удар срабатывает, когда одновременно:
 *  - флюкс по соседнему кадру не меньше `rmsFluxDb`;
 *  - уровень кадра не ниже скользящего порога тишины;
 *  - с прошлого удара прошло не меньше `minTransMs` (с поправкой на
 *    задержку детекта — см. `MAX_DETECT_LAG_MS`).
 */
export const feedOnsetFrame = (
  frame: LevelFrame,
  state: OnsetDetectorState,
  tune: OnsetDetectorTune = DEFAULT_ONSET_TUNE,
): OnsetUpdate => {
  const nowMs = frame.timestampMs;
  const db = rmsToDb(frame.rms);

  // Задержка детекта: удар виден только в первом кадре после него, поэтому
  // момент удара известен с точностью до интервала между кадрами.
  const frameGapMs = state.prevFrameMs === null
    ? 0
    : Math.max(0, nowMs - state.prevFrameMs);

  // Момент удара для отчёта: физический удар лежит между предыдущим кадром
  // и этим, поэтому лучшая оценка при равномерном распределении — середина
  // интервала. Метка кадра (nowMs) систематически опоздаёт на половину кадра
  // (8 мс при 60 Гц, 17 мс при 30 Гц), и это смещение целиком попадает в
  // квантование и в «среднюю ошибку» (§8.4). Потолок — как у рефрактера:
  // после долгой паузы (вкладка в фоне) середина интервала в минуту ничего
  // не значит.
  const onsetAtMs = nowMs - Math.min(frameGapMs, MAX_DETECT_LAG_MS) / 2;

  // Фон комнаты: последняя надёжная оценка. Пока оценки нет — порог
  // тишины абсолютный, а не выдуманный.
  const floorDb = state.noiseFloorDb;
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

  // Очень резкий взлёт — это удар даже тогда, когда уровень не дотянул до
  // скользящего порога шума.
  //
  // Скользящий порог (фон + 3 дБ) отсекает ровный шум комнаты, и это
  // правильно: без него после каждой паузы ловился бы «удар» (+6 дБ, с
  // которого шум просто возвращается). Но он же убивал настоящие
  // транзиенты: щелчок или хлопок, случившиеся в паузе или в шумной
  // комнате, оказывались ниже порога и молчали.
  //
  // Различать их можно по ВЗЛЁТУ: возвращение шума — это +6 дБ, а
  // транзиент — это десятки децибел за один кадр. Поэтому очень резкий
  // взлёт проходит порог шума, а умеренный — по-прежнему требует тишины
  // вокруг.
  const sharpBurst = fluxDb >= SHARP_FLUX_DB;
  const passesNoiseGate = !quiet || sharpBurst;


  // Рефрактер с поправкой на задержку детекта: удар засчитывается, если
  // между ударами МОГЛО пройти `minTransMs`. Без поправки интервал 125 мс
  // при 60 Гц выглядит как 108 мс, и вторая шестнадцатая пропадает.
  const sinceLastOnsetMs = state.lastOnsetMs === null ? null : nowMs - state.lastOnsetMs;
  const refractoryOk = sinceLastOnsetMs === null
    || sinceLastOnsetMs + Math.min(frameGapMs, MAX_DETECT_LAG_MS)
      >= tune.minTransMs - REFRACTORY_EPSILON_MS;

  // Фон комнаты меряется по ТИХИМ кадрам: громкий кадр — это удар, а не фон.
  // Пока ударов не было (первые кадры) или они закончились (комната стала
  // громче), громкий кадр тоже годится — но только если он не похож на
  // атаку. Иначе в шумной комнате фон не измерялся бы вовсе, а порог
  // остался бы абсолютным и ловил бы шум как удары.
  const recent = recentNoiseSamples(state.history, nowMs, NOISE_WINDOW_MS);
  const isAttack = fluxDb >= tune.rmsFluxDb - FLUX_EPSILON_DB;
  const sinceLastOnset = state.lastOnsetMs === null ? null : nowMs - state.lastOnsetMs;
  const noRecentOnset = sinceLastOnset === null || sinceLastOnset >= FLOOR_RISE_GUARD_MS;
  const noiseSample: NoiseSample | null = Number.isFinite(db)
    && (quiet || (!isAttack && noRecentOnset))
    ? { atMs: nowMs, db }
    : null;
  const history = noiseSample === null ? recent : [...recent, noiseSample];

  // Оценка обновляется, только когда тихих кадров набралось достаточно;
  // иначе держим последнюю надёжную (в плотной игре фон не видно, и
  // откат к абсолютному порогу тишины был бы хуже).
  const measured = history.length >= MIN_NOISE_SAMPLES ? estimateNoiseFloorDb(history) : null;

  // Уровень предыдущего кадра обновляется ВСЕГДА, даже если кадр признан
  // «тихим»: иначе после паузы опорой станет тишина, всплеск даст +∞, и
  // ударом окажется шум комнаты (ошибка wavecode).
  const base: OnsetDetectorState = {
    ...state,
    prevDb: db,
    prevFrameMs: nowMs,
    history,
    noiseFloorDb: measured ?? state.noiseFloorDb,
  };

  if (!passesNoiseGate || !fluxOk || !refractoryOk) {
    return { state: base, onset: null, self: null };
  }

  const event: OnsetEvent = {
    atMs: onsetAtMs,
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
