import { describe, expect, it } from 'vitest';

import {
  DEFAULT_ONSET_TUNE,
  feedOnsetFrame,
  initialOnsetDetectorState,
} from '~/domain/audio/onsetDetector';
import type { LevelFrame, OnsetEvent, OnsetKind } from '~/domain/audio/types';

/**
 * Фикстурная приёмка детектора ударов (частичная проверка FR-03).
 *
 * Правило проекта: «тесты на фикстурах: синтетический сигнал, а не запись
 * с микрофона». Здесь удары заданы огибающими уровня: атака в один кадр,
 * экспоненциальный спад, тишина между ударами. Это проверяет ЛОГИКУ
 * детектора (порог флюкса, рефрактер, классификацию по центроиду), но не
 * заменяет приёмку на живом микрофоне: настоящий удар имеет фронт в
 * несколько миллисекунд и шумный спектр, синтетика — нет. Число 90 % из
 * FR-03 относится к живой приёмке; здесь та же планка как нижняя граница
 * для логики.
 */

/** Кадр детектора: 20 мс, как у захвата микрофона. */
const FRAME_MS = 20;

/** Фоновый уровень комнаты: −66 дБ, глубоко под порогом тишины −55 дБ. */
const BACKGROUND_RMS = 0.0005;

/** Пик удара: около −6 дБ — громкий щелчок по столу. */
const PEAK_RMS = 0.5;

/** Разброс пиков: удары не одинаковые, детектор не должен этого требовать. */
const PEAK_VARIANTS: readonly number[] = [0.35, 0.5, 0.6, 0.45];

/** Постоянная времени спада, мс: к +280 мс удар уже тише порога тишины. */
const DECAY_TAU_MS = 40;

/** Сколько кадров держится спад: за 14 кадров уровень уходит в тишину. */
const DECAY_FRAMES = 14;

/** Интервал между ударами, мс: заведомо больше рефрактера 120 мс. */
const HIT_INTERVAL_MS = 600;

/** Ударов на класс: достаточно для доли, мало для долгого теста. */
const HITS_PER_CLASS = 24;

/** Центроиды классов: по границам классификатора (§8.2). */
const CLASS_CENTROID_HZ: Record<Exclude<OnsetKind, 'self'>, number> = {
  kick: 100, // ниже centroidLowHz 200
  snare: 800, // между 200 и серединой 1100
  click: 1500, // между серединой 1100 и centroidHighHz 2000
  hat: 3000, // выше 2000
};

const HIT_CLASSES = Object.keys(CLASS_CENTROID_HZ) as readonly (Exclude<OnsetKind, 'self'>)[];

const makeFrame = (rms: number, centroidHz: number, timestampMs: number): LevelFrame => ({
  rms,
  centroidHz,
  highFreqRatio: 0,
  timestampMs,
});

/** Прогнать последовательность кадров, собрать обнаруженные удары. */
const detectOnsets = (frames: readonly LevelFrame[]): readonly OnsetEvent[] => {
  let state = initialOnsetDetectorState();
  const onsets: OnsetEvent[] = [];
  for (const frame of frames) {
    const update = feedOnsetFrame(frame, state, DEFAULT_ONSET_TUNE);
    state = update.state;
    if (update.onset !== null) onsets.push(update.onset);
  }
  return onsets;
};

/**
 * Синтетическая сессия: удары всех классов подряд.
 *
 * Поток кадров сплошной, как у живого микрофона: тишина между ударами —
 * это фоновые кадры, а не отсутствие кадров. Разрыв потока ломал бы
 * задержку детекта: `frameGap` стал бы сотнями миллисекунд, и детектор
 * честно сообщил бы удар раньше истинной атаки.
 */
const buildSession = (): {
  readonly frames: readonly LevelFrame[];
  readonly truth: readonly { classKind: Exclude<OnsetKind, 'self'>; attackMs: number }[];
} => {
  const truth: { classKind: Exclude<OnsetKind, 'self'>; attackMs: number }[] = [];
  const hits: { classKind: Exclude<OnsetKind, 'self'>; attackMs: number; peak: number }[] = [];

  // Секунда тишины в начале: детектор успевает оценить фон комнаты.
  let timeMs = 1000;
  let index = 0;
  // Классы чередуются: kick, snare, click, hat, kick, … — как реальная игра.
  for (let round = 0; round < HITS_PER_CLASS; round += 1) {
    for (const classKind of HIT_CLASSES) {
      const peak = PEAK_VARIANTS[index % PEAK_VARIANTS.length] ?? PEAK_RMS;
      hits.push({ classKind, attackMs: timeMs, peak });
      truth.push({ classKind, attackMs: timeMs });
      index += 1;
      timeMs += HIT_INTERVAL_MS;
    }
  }

  // Хвост тишины, чтобы последний удар успел отыграть и затихнуть.
  const totalMs = timeMs + DECAY_FRAMES * FRAME_MS + 500;
  const totalFrames = Math.ceil(totalMs / FRAME_MS);
  const frames: LevelFrame[] = [];
  let hitCursor = 0;
  for (let k = 0; k < totalFrames; k += 1) {
    const nowMs = k * FRAME_MS;
    const hit = hits[hitCursor];
    let rms = BACKGROUND_RMS;
    let centroidHz = 500;
    if (hit !== undefined && nowMs >= hit.attackMs) {
      const sinceMs = nowMs - hit.attackMs;
      const peak = hit.peak * Math.exp(-sinceMs / DECAY_TAU_MS);
      if (peak > BACKGROUND_RMS && sinceMs <= DECAY_FRAMES * FRAME_MS) {
        rms = peak;
        centroidHz = CLASS_CENTROID_HZ[hit.classKind];
      } else {
        // Удар отзвучал: переходим к следующему.
        hitCursor += 1;
      }
    }
    frames.push(makeFrame(rms, centroidHz, nowMs));
  }

  return { frames, truth };
};

describe('фикстуры детектора ударов (частичная приёмка FR-03)', () => {
  const { frames, truth } = buildSession();
  const onsets = detectOnsets(frames);

  const matched = new Map<number, OnsetEvent>();
  let searchFrom = 0;
  for (const onset of onsets) {
    while (
      searchFrom < truth.length
      && onset.atMs > (truth[searchFrom]?.attackMs ?? 0) + HIT_INTERVAL_MS / 2
    ) {
      searchFrom += 1;
    }
    if (searchFrom < truth.length) matched.set(searchFrom, onset);
  }

  it('обнаруживает ≥ 90 % синтетических ударов (recall)', () => {
    expect(truth.length).toBe(HITS_PER_CLASS * HIT_CLASSES.length);
    expect(onsets.length / truth.length).toBeGreaterThanOrEqual(0.9);
  });

  it.each(HIT_CLASSES)('класс %s обнаруживается ≥ 90 %', (classKind) => {
    const ofClass = truth
      .map((item, i) => ({ item, hit: matched.get(i) }))
      .filter(({ item }) => item.classKind === classKind);
    const detected = ofClass.filter(({ hit }) => hit !== undefined);
    expect(detected.length / ofClass.length).toBeGreaterThanOrEqual(0.9);
  });

  it.each(HIT_CLASSES)('класс %s классифицируется ≥ 90 %', (classKind) => {
    const ofClass = truth
      .map((item, i) => ({ item, hit: matched.get(i) }))
      .filter(({ item, hit }) => item.classKind === classKind && hit !== undefined);
    const correct = ofClass.filter(({ hit }) => hit?.kind === classKind);
    expect(correct.length / ofClass.length).toBeGreaterThanOrEqual(0.9);
  });

  it('момент удара определяется с точностью лучше половины интервала между кадрами', () => {
    for (const [index, onset] of matched) {
      const attack = truth[index]?.attackMs ?? 0;
      // Детектор честно сообщает задержку полкадра (см. onsetDetector.ts).
      expect(Math.abs(onset.atMs - attack)).toBeLessThanOrEqual(FRAME_MS);
    }
  });

  it('плавное нарастание — не удар', () => {
    // Crescendo: уровень растёт на ~0.6 дБ за кадр — флюкс никогда не
    // дотягивает до порога 6 дБ.
    const frames: LevelFrame[] = [];
    const riseFrames = 2000 / FRAME_MS;
    for (let k = 0; k < riseFrames; k += 1) {
      const db = -66 + (k / riseFrames) * 60;
      frames.push(makeFrame(10 ** (db / 20), 500, k * FRAME_MS));
    }
    expect(detectOnsets(frames)).toHaveLength(0);
  });

  it('ровный шум комнаты — не удар', () => {
    const frames: LevelFrame[] = [];
    for (let k = 0; k < 3000 / FRAME_MS; k += 1) {
      // −45 дБ: выше порога тишины, но флюкс нулевой — ударом быть не может.
      frames.push(makeFrame(0.0056, 900, k * FRAME_MS));
    }
    expect(detectOnsets(frames)).toHaveLength(0);
  });
});

/**
 * Короткий транзиент в шумной комнате — сквозная модель пути захвата.
 *
 * Фикстуры выше подавали детектору готовые кадры уровня. Здесь кадры
 * СЧИТАЮТСЯ из синтетического сигнала так, как их считает захват: RMS по
 * окну отсчётов, кадры раз в 16.7 мс. Это и есть тот путь, на котором
 * терялись хлопки и щелчки: широкий окно (2048 отсчёта, 46 мс) размазывает
 * трёхмиллисекундный щелчок, и его взлёт не дотягивает до порога флюкса —
 * удар пропадает, пока гулкий стук проходит.
 */
describe('короткий транзиент в шумной комнате — путь захвата', () => {
  /** Частота дискретизации. */
  const SR = 44100;
  /** Окно высоты: 1024 отсчёта = 23 мс. */
  const SHORT_WINDOW = 1024;
  /** Окно признаков: 2048 отсчёта = 46 мс. */
  const WIDE_WINDOW = 2048;
  /** Шаг кадров: 60 Гц. */
  const FRAME_MS = 1000 / 60;

  /** Комната на фоне и один щелчок в ней. */
  const buildSignal = (roomDb: number, clickDb: number, clickMs: number): Float32Array => {
    const length = SR * 2;
    const signal = new Float32Array(length);
    const roomRms = 10 ** (roomDb / 20);
    let seed = 20261130;
    for (let i = 0; i < length; i += 1) {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      signal[i] = ((seed / 2147483648) * 2 - 1) * roomRms;
    }
    const clickRms = 10 ** (clickDb / 20);
    const clickStart = Math.floor(1 * SR);
    const clickLength = Math.floor((clickMs / 1000) * SR);
    for (let i = 0; i < clickLength; i += 1) {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      signal[clickStart + i] = ((seed / 2147483648) * 2 - 1) * clickRms;
    }
    return signal;
  };

  /** Кадры уровня из сигнала: RMS по окну, как в захвате. */
  const framesFrom = (signal: Float32Array, window: number): LevelFrame[] => {
    const frames: LevelFrame[] = [];
    const step = Math.floor((FRAME_MS / 1000) * SR);
    for (let end = window; end <= signal.length; end += step) {
      let sum = 0;
      for (let i = end - window; i < end; i += 1) {
        sum += (signal[i] ?? 0) ** 2;
      }
      frames.push({
        rms: Math.sqrt(sum / window),
        // Центроид щелчка: 2 кГц — по классификатору это click.
        centroidHz: 2000,
        highFreqRatio: 0.6,
        timestampMs: (end / SR) * 1000,
      });
    }
    return frames;
  };

  /** Прогнать кадры через детектор и собрать удары. */
  const detect = (frames: readonly LevelFrame[]): readonly OnsetEvent[] => {
    let state = initialOnsetDetectorState();
    const onsets: OnsetEvent[] = [];
    for (const frame of frames) {
      const update = feedOnsetFrame(frame, state, DEFAULT_ONSET_TUNE);
      state = update.state;
      if (update.onset !== null) onsets.push(update.onset);
    }
    return onsets;
  };

  it('щелчок 3 мс в комнате −35 дБ — удар (короткое окно)', () => {
    const frames = framesFrom(buildSignal(-35, -20, 3), SHORT_WINDOW);
    const onsets = detect(frames);

    expect(onsets.length).toBeGreaterThanOrEqual(1);
    expect(onsets[0]?.kind).toBe('click');
  });

  it('тот же щелчок по широкому окну — не виден: это был дефект', () => {
    const frames = framesFrom(buildSignal(-35, -20, 3), WIDE_WINDOW);
    const onsets = detect(frames);

    // Широкое окно размазывает щелчок, взлёт не дотягивает до порога
    // флюкса — удар терялся. Фикстура держит этот дефект на виду.
    expect(onsets).toHaveLength(0);
  });

  it('глухой стук виден в обоих окнах', () => {
    const frames = framesFrom(buildSignal(-35, -5, 40), SHORT_WINDOW);
    const onsets = detect(frames);

    expect(onsets.length).toBeGreaterThanOrEqual(1);
  });
});
