import { describe, expect, it } from 'vitest';

import {
  DEFAULT_ONSET_TUNE,
  feedOnsetFrame,
  initialOnsetDetectorState,
  noteSelfSound,
} from '~/domain/audio/onsetDetector';
import type { OnsetDetectorState } from '~/domain/audio/onsetDetector';
import type { LevelFrame, OnsetEvent } from '~/domain/audio/types';

/** Амплитуда по уровню в дБ. */
const dbToRms = (db: number): number => 10 ** (db / 20);

const level = (
  rms: number,
  atMs: number,
  centroidHz = 1000,
  highFreqRatio = 0.1,
): LevelFrame => ({
  rms,
  centroidHz,
  highFreqRatio,
  timestampMs: atMs,
});

/** Кадр заданного уровня в дБ. */
const levelDb = (db: number, atMs: number, centroidHz = 1000): LevelFrame =>
  level(dbToRms(db), atMs, centroidHz);

/** Прогоняет кадры и собирает отданные удары. */
const run = (
  frames: readonly LevelFrame[],
  initialState: OnsetDetectorState = initialOnsetDetectorState(),
) => {
  let state = initialState;
  const onsets: OnsetEvent[] = [];
  const selfs: OnsetEvent[] = [];
  for (const frame of frames) {
    const update = feedOnsetFrame(frame, state);
    state = update.state;
    if (update.onset !== null) onsets.push(update.onset);
    if (update.self !== null) selfs.push(update.self);
  }
  return { state, onsets, selfs };
};

/** Ровно такой фон комнаты: −33.98 дБ. */
const FLOOR_RMS = 0.02;
/** Удар: −6.02 дБ. */
const PEAK_RMS = 0.5;
/** Шаг кадров анализатора в тестах: 50 Гц. */
const FRAME_MS = 20;

/**
 * Поток кадров: фон, поверх — удары-пики с экспоненциальным затуханием.
 * Ровно тот поток, на котором прежний детектор терял удары и давал ложные
 * срабатывания.
 *
 * `frameMs` — шаг кадров: в браузере анализатор спрашивает кадры по
 * `requestAnimationFrame`, и частота кадров там плавает (обычно 60 Гц, на
 * 120-Гц экране — 120, в фоновой вкладке — реже). Детектор не должен зависеть
 * от того, как часто приходят кадры.
 */
const stream = (
  ioiMs: number,
  decayMs: number,
  hits: number,
  frameMs: number = FRAME_MS,
): LevelFrame[] => {
  const frames: LevelFrame[] = [];
  const lastHitMs = 100 + (hits - 1) * ioiMs;
  const frameCount = Math.ceil((lastHitMs + decayMs + 200) / frameMs);
  for (let index = 0; index <= frameCount; index += 1) {
    const t = index * frameMs;
    let rms = FLOOR_RMS;
    for (let i = 0; i < hits; i += 1) {
      const hitAtMs = 100 + i * ioiMs;
      if (t < hitAtMs) continue;
      const dt = t - hitAtMs;
      rms = dt === 0 ? PEAK_RMS : FLOOR_RMS + (PEAK_RMS - FLOOR_RMS) * Math.exp((-3 * dt) / decayMs);
      if (dt === 0) break;
    }
    frames.push(level(rms, t));
  }
  return frames;
};

/** Моменты настоящих ударов в потоке. */
const hitTimes = (ioiMs: number, hits: number): number[] =>
  Array.from({ length: hits }, (_, index) => 100 + index * ioiMs);

/**
 * Двойной фронт: один физический удар, давший два пика.
 *
 * Так звучит стук по столу: палец отскакивает и бьёт второй раз. Второй пик
 * — не новая нота, но детектор не знает об этом и видит только два пика в
 * потоке.
 */
const doubleFront = (firstMs: number, gapMs: number, frameMs: number): LevelFrame[] => {
  const frames: LevelFrame[] = [];
  const lastMs = firstMs + gapMs + 200;
  for (let t = 0; t <= lastMs; t += frameMs) {
    let rms = FLOOR_RMS;
    for (const hitAtMs of [firstMs, firstMs + gapMs]) {
      const dt = t - hitAtMs;
      if (dt < 0) continue;
      const level = dt === 0
        ? PEAK_RMS
        : FLOOR_RMS + (PEAK_RMS - FLOOR_RMS) * Math.exp((-3 * dt) / 120);
      if (level > rms) rms = level;
    }
    frames.push(level(rms, t));
  }
  return frames;
};

const INTERVALS = [125, 150, 187.5, 250, 375, 500, 1000] as const;
const DECAYS = [120, 300] as const;

describe('feedOnsetFrame — темп и затухание', () => {
  for (const decayMs of DECAYS) {
    for (const ioiMs of INTERVALS) {
      it(`интервал ${ioiMs} мс, затухание ${decayMs} мс: 8 ударов из 8, лишних нет`, () => {
        const { onsets } = run(stream(ioiMs, decayMs, 8));

        expect(onsets).toHaveLength(8);

        const hits = hitTimes(ioiMs, 8);
        onsets.forEach((onset, index) => {
          const hitMs = hits[index] ?? 0;
          // Метка удара — середина интервала между кадрами: удар физически
          // лежит между предыдущим кадром и кадром атаки, поэтому ошибка
          // оценки не превышает половины кадра ни в одну сторону.
          expect(onset.atMs).toBeGreaterThanOrEqual(hitMs - FRAME_MS / 2 - 0.001);
          expect(onset.atMs).toBeLessThanOrEqual(hitMs + FRAME_MS / 2 + 0.001);
        });
      });
    }
  }

  it('затухание не даёт ложных срабатываний между ударами', () => {
    const { onsets } = run(stream(500, 300, 8));

    expect(onsets).toHaveLength(8);
  });
});

describe('feedOnsetFrame — частота кадров анализатора', () => {
  // 60 Гц — обычный rAF, 30 Гц — вдвое реже (старый ноутбук, фоновая
  // вкладка, тяжёлая отрисовка). Детектор не должен зависеть от того, как
  // часто приходят кадры: иначе шестнадцатые на быстром темпе просто
  // исчезают.
  const RATES = [
    { frameMs: 1000 / 60, label: '60 Гц' },
    { frameMs: 1000 / 30, label: '30 Гц' },
  ] as const;

  for (const { frameMs, label } of RATES) {
    for (const ioiMs of [125, 150, 187.5, 250]) {
      it(`${label}, интервал ${ioiMs} мс: 8 ударов из 8, лишних нет`, () => {
        const { onsets } = run(stream(ioiMs, 120, 8, frameMs));

        expect(onsets).toHaveLength(8);

        const hits = hitTimes(ioiMs, 8);
        onsets.forEach((onset, index) => {
          const hitMs = hits[index] ?? 0;
          // Удар пойман в первом кадре после него, а метка удара — середина
          // интервала между кадрами: ошибка не больше половины кадра.
          expect(onset.atMs).toBeGreaterThanOrEqual(hitMs - frameMs / 2 - 0.001);
          expect(onset.atMs).toBeLessThanOrEqual(hitMs + frameMs / 2 + 0.001);
        });
      });
    }
  }
});

describe('feedOnsetFrame — фон комнаты не ползёт за игрой', () => {
  /**
   * Плотная игра: сначала тишина (фон комнаты измеряется), потом удары один за
   * другим, причём хвост удара ещё громче порога — тихих кадров между ударами
   * не остаётся вовсе.
   */
  const densePlay = (options: {
    readonly floorDb: number;
    readonly hitDb: number;
    readonly ioiMs: number;
    readonly decayMs: number;
    readonly frameMs: number;
    readonly quietMs: number;
  }): LevelFrame[] => {
    const { floorDb, hitDb, ioiMs, decayMs, frameMs, quietMs } = options;
    const hits = 16;
    const lastHitMs = quietMs + (hits - 1) * ioiMs;
    const frameCount = Math.ceil((lastHitMs + 400) / frameMs);
    const frames: LevelFrame[] = [];
    for (let index = 0; index <= frameCount; index += 1) {
      const t = index * frameMs;
      let db = floorDb;
      for (let i = 0; i < hits; i += 1) {
        const hitAtMs = quietMs + i * ioiMs;
        if (t < hitAtMs) continue;
        const dt = t - hitAtMs;
        db = dt === 0
          ? hitDb
          : floorDb + (hitDb - floorDb) * Math.exp((-3 * dt) / decayMs);
        if (dt === 0) break;
      }
      frames.push(levelDb(db, t));
    }
    return frames;
  };

  const DENSE = {
    floorDb: -40,
    hitDb: -13,
    ioiMs: 125,
    decayMs: 300,
    frameMs: FRAME_MS,
    quietMs: 1000,
  } as const;
  it('оценка фона остаётся на уровне комнаты, а не поднимается к ударам', () => {
    const { state } = run(densePlay(DENSE));

    expect(state.noiseFloorDb).not.toBeNull();
    // Настоящий фон −40 дБ; удары бьют по −13 дБ. Порог не должен уехать к
    // уровню собственной игры: тогда тихие удары перестают находиться.
    expect(state.noiseFloorDb ?? 0).toBeLessThanOrEqual(-36);
  });

  it('оценка не обнуляется и не становится NaN, когда тихих кадров нет', () => {
    const { state } = run(densePlay(DENSE));

    expect(state.noiseFloorDb).not.toBeNull();
    expect(Number.isFinite(state.noiseFloorDb)).toBe(true);
  });

  it('удары в плотной игре находятся все', () => {
    const { onsets } = run(densePlay(DENSE));

    expect(onsets).toHaveLength(16);
  });
});

describe('feedOnsetFrame — тишина и всплески', () => {
  it('тишина не даёт ударов', () => {
    const { onsets } = run([
      level(0.0005, 0),
      level(0.0004, 50),
      level(0.0005, 100),
    ]);

    expect(onsets).toHaveLength(0);
  });

  it('резкий всплеск даёт удар в момент кадра', () => {
    const { onsets } = run([
      level(0.02, 0),
      level(0.5, 100, 120),
    ]);

    expect(onsets).toHaveLength(1);
    // Метка удара — середина интервала между кадрами. Удар был где-то между
    // 0 и 100 мс; сдвиг срезается потолком задержки (50 мс), поэтому метка —
    // 100 − 25 = 75, а не 100 и не 50.
    expect(onsets[0]?.atMs).toBe(75);
    expect(onsets[0]?.strength).toBeGreaterThan(0.8);
    expect(onsets[0]?.strength).toBeLessThanOrEqual(1);
    expect(onsets[0]?.confidence).toBeGreaterThan(0);
    expect(onsets[0]?.confidence).toBeLessThanOrEqual(1);
  });

  it('спад после удара не даёт второго срабатывания', () => {
    const { onsets } = run([
      level(0.02, 0),
      level(0.5, 100, 120),
      level(0.02, 200),
      level(0.02, 300),
    ]);

    expect(onsets).toHaveLength(1);
  });

  it('уровень предыдущего кадра обновляется и для «тихих» кадров', () => {
    const { state } = run([levelDb(-34, 0), levelDb(-60, 20)]);

    expect(state.prevDb).toBe(-60);
  });

  it('первый кадр после цифровой тишины не даёт ложного удара', () => {
    // Калибровка: фон −34 дБ, порог тишины −31 дБ. Если бы опорой взялась
    // тишина, всплеск дал бы +∞ дБ и шум комнаты стал бы ударом.
    const state = initialOnsetDetectorState(-34);
    const { onsets } = run([level(0, 0), levelDb(-34, 20)], state);

    expect(onsets).toHaveLength(0);
  });

  it('удар после цифровой тишины всё же ловится', () => {
    const state = initialOnsetDetectorState(-34);
    const { onsets } = run([level(0, 0), levelDb(-6, 20)], state);

    expect(onsets).toHaveLength(1);
    // Удар между кадрами 0 и 20: метка — середина интервала, 10 мс.
    expect(onsets[0]?.atMs).toBe(10);
  });
});

describe('feedOnsetFrame — классификация строго по спектру', () => {
  const kindOf = (centroidHz: number): string | undefined =>
    run([levelDb(-34, 0), levelDb(-6, 100, centroidHz)]).onsets[0]?.kind;

  it('100 Гц — kick, 500 Гц — snare, 1200 Гц — click, 3000 Гц — hat', () => {
    expect(kindOf(100)).toBe('kick');
    expect(kindOf(500)).toBe('snare');
    expect(kindOf(1200)).toBe('click');
    expect(kindOf(3000)).toBe('hat');
  });

  it('слабый, но низкочастотный удар — kick, а не click', () => {
    const { onsets } = run([levelDb(-66, 0), levelDb(-46, 100, 120)]);

    expect(onsets).toHaveLength(1);
    expect(onsets[0]?.kind).toBe('kick');
    expect(onsets[0]?.strength).toBeLessThan(0.3);
  });
});

describe('feedOnsetFrame — порог флюкса', () => {
  it('всплеск ровно в 6 дБ срабатывает', () => {
    const { onsets } = run([levelDb(-20, 0), levelDb(-14, 100)]);

    expect(onsets).toHaveLength(1);
  });

  it('всплеск в 5.9 дБ не срабатывает', () => {
    const { onsets } = run([levelDb(-20, 0), levelDb(-14.1, 100)]);

    expect(onsets).toHaveLength(0);
  });

  it('уверенность тем больше, чем флюкс дальше порога', () => {
    const near = run([levelDb(-20, 0), levelDb(-14, 100)]).onsets;
    const far = run([levelDb(-30, 0), levelDb(-6, 100)]).onsets;

    expect(near[0]?.confidence).toBe(0);
    expect(far[0]?.confidence).toBeGreaterThan(near[0]?.confidence ?? 0);
    expect(far[0]?.confidence).toBeLessThanOrEqual(1);
  });
});

describe('feedOnsetFrame — скользящий порог шума', () => {
  const background = (db: number, frames: number): LevelFrame[] =>
    Array.from({ length: frames }, (_, index) => levelDb(db, index * FRAME_MS));

  it('тихий удар над фоном −30 дБ не срабатывает', () => {
    const { onsets } = run([...background(-30, 10), levelDb(-28, 10 * FRAME_MS)]);

    expect(onsets).toHaveLength(0);
  });

  it('всплеск выше порога флюкса, но ниже порога шума — не удар', () => {
    // Фон −34 дБ (порог шума −31 дБ), затем провал до −55 дБ и подъём до
    // −49 дБ: флюкс +6 дБ (порог флюкса пройден), но уровень ниже порога
    // шума — ударом это не считается. Без порога шума такой «удар» ловился
    // бы после каждой паузы.
    const { onsets } = run([
      ...background(-34, 10),
      levelDb(-55, 10 * FRAME_MS),
      levelDb(-49, 11 * FRAME_MS),
    ]);

    expect(onsets).toHaveLength(0);
  });

  it('на тихом фоне −60 дБ тот же удар срабатывает', () => {
    const { onsets } = run([...background(-60, 10), levelDb(-28, 10 * FRAME_MS)]);

    expect(onsets).toHaveLength(1);
    // Фон шёл кадрами по 20 мс, удар пойман в кадре 200: метка — середина
    // интервала между кадрами, 190 мс.
    expect(onsets[0]?.atMs).toBe(10 * FRAME_MS - FRAME_MS / 2);
  });

  it('очень резкий взлёт ниже порога шума — удар', () => {
    // Пауза (−55 дБ), затем резкий щелчок (−37 дБ): взлёт +18 дБ за кадр.
    // Уровень ниже скользящего порога шума (−31 дБ), но такой взлёт — это
    // настоящий транзиент, а не возврат шума после паузы (+6 дБ).
    const { onsets } = run([
      ...background(-34, 10),
      levelDb(-55, 10 * FRAME_MS),
      levelDb(-37, 11 * FRAME_MS),
    ]);

    expect(onsets).toHaveLength(1);
  });

  it('калибровка задаёт порог шума до накопления скользящей оценки', () => {
    const state = initialOnsetDetectorState(-30);
    const { onsets } = run([levelDb(-28, 100)], state);

    expect(onsets).toHaveLength(0);
  });
});

describe('feedOnsetFrame — отбраковка «своего» звука', () => {
  it('удар, совпавший по времени и спектру, не попадает в ритм', () => {
    const state = noteSelfSound(initialOnsetDetectorState(), { atMs: 100, centroidHz: 500 });
    const { onsets, selfs } = run([levelDb(-34, 0), levelDb(-6, 100, 500)], state);

    expect(onsets).toHaveLength(0);
    expect(selfs).toHaveLength(1);
    expect(selfs[0]?.kind).toBe('self');
    // Метка «своего» звука — та же середина интервала, что и у обычного удара.
    expect(selfs[0]?.atMs).toBe(75);
  });

  it('удар в 40 мс от «своего» — обычный', () => {
    const state = noteSelfSound(initialOnsetDetectorState(), { atMs: 60, centroidHz: 500 });
    const { onsets, selfs } = run([levelDb(-34, 0), levelDb(-6, 100, 500)], state);

    expect(onsets).toHaveLength(1);
    expect(selfs).toHaveLength(0);
    expect(onsets[0]?.kind).toBe('snare');
  });

  it('совпадение по спектру тоже нужно: другой тембр — обычный удар', () => {
    const state = noteSelfSound(initialOnsetDetectorState(), { atMs: 100, centroidHz: 500 });
    const { onsets, selfs } = run([levelDb(-34, 0), levelDb(-6, 100, 3000)], state);

    expect(onsets).toHaveLength(1);
    expect(selfs).toHaveLength(0);
  });

  it('широкополосный «свой» звук отбраковывается по одному времени', () => {
    // Наш барабан — мембрана плюс шум: спектр широкий, и центроид хлопка,
    // услышанного из колонок, не обязан совпасть с нашим. Сверяем по
    // времени — иначе петля остаётся.
    const state = noteSelfSound(initialOnsetDetectorState(), {
      atMs: 100,
      centroidHz: 600,
      broadband: true,
    });
    const { onsets, selfs } = run([levelDb(-34, 0), levelDb(-6, 100, 2500)], state);

    expect(onsets).toHaveLength(0);
    expect(selfs).toHaveLength(1);
  });

  it('широкополосная отметка не съедает удар вдали по времени', () => {
    const state = noteSelfSound(initialOnsetDetectorState(), {
      atMs: 100,
      centroidHz: 600,
      broadband: true,
    });
    const { onsets, selfs } = run([levelDb(-34, 0), levelDb(-6, 300, 2500)], state);

    expect(onsets).toHaveLength(1);
    expect(selfs).toHaveLength(0);
  });

  it('отметка «своего» звука не влияет на состояние детектора', () => {
    const state = noteSelfSound(initialOnsetDetectorState(), { atMs: 100, centroidHz: 500 });

    expect(state.selfSounds).toHaveLength(1);
    expect(state.selfSounds[0]?.atMs).toBe(100);
  });
});

describe('feedOnsetFrame — рефрактер', () => {
  it('два удара на расстоянии 80 мс → одно срабатывание', () => {
    const { onsets } = run([
      levelDb(-34, 0),
      levelDb(-6, 100),
      levelDb(-34, 160),
      levelDb(-6, 180),
    ]);

    expect(onsets).toHaveLength(1);
    // Первый кадр пришёл через 100 мс после предыдущего: метка удара —
    // середина интервала, но сдвиг срезан потолком задержки (100 − 25 = 75).
    expect(onsets[0]?.atMs).toBe(75);
  });

  it('два удара на расстоянии 150 мс → два срабатывания', () => {
    const { onsets } = run([
      levelDb(-34, 0),
      levelDb(-6, 100),
      levelDb(-34, 220),
      levelDb(-6, 250),
    ]);

    expect(onsets).toHaveLength(2);
    // Второй удар пойман в кадре 250, предыдущий кадр — 220: метка удара —
    // середина интервала, 235 мс.
    expect(onsets[1]?.atMs).toBe(235);
  });

  it('шестнадцатая при 120 BPM (интервал 125 мс) не съедается рефрактером', () => {
    const { onsets } = run(stream(125, 120, 8));

    expect(onsets).toHaveLength(8);
  });

  it('рефрактер по умолчанию — 120 мс (§8.2)', () => {
    expect(DEFAULT_ONSET_TUNE.minTransMs).toBe(120);
  });

  it('эффективный рефрактер зависит от частоты кадров — и это зафиксировано', () => {
    // Один и тот же физический дребезг: пики на 100 и 180 мс.
    const at60 = run(doubleFront(100, 80, 1000 / 60)).onsets;
    const at30 = run(doubleFront(100, 80, 1000 / 30)).onsets;

    // При 60 Гц рефрактер (120 − 16.7 ≈ 103 мс) дребезг 80 мс отсекает.
    expect(at60).toHaveLength(1);
    // При 30 Гц эффективный рефрактер падает до ≈87 мс, и тот же дребезг
    // проходит как два удара. Это не баг, а предел измерения: на 30 Гц
    // «80 мс» и «125 мс» неразличимы (±33 мс ошибки на удар). Ограничение
    // описано в §8.2 постановки, и тест держит его на виду: если рефрактер
    // переделают, тест обрушится и заставит обновить и документ.
    expect(at30).toHaveLength(2);
  });
});

describe('feedOnsetFrame — метка удара', () => {
  it('метка — середина интервала между кадрами, а не время кадра', () => {
    // Удар случился где-то между кадрами 0 и 40: середина — 20 мс.
    const { onsets } = run([levelDb(-34, 0), levelDb(-6, 40)]);

    expect(onsets).toHaveLength(1);
    expect(onsets[0]?.atMs).toBe(20);
  });

  it('после долгой паузы сдвиг срезается потолком задержки', () => {
    // Интервал 400 мс: сдвиг к середине был бы 200 мс, но после паузы
    // (вкладка в фоне) середина ничего не значит — потолок даёт 25 мс.
    const { onsets } = run([levelDb(-34, 0), levelDb(-6, 400)]);

    expect(onsets).toHaveLength(1);
    expect(onsets[0]?.atMs).toBe(375);
  });
});

describe('initialOnsetDetectorState — калибровка фона', () => {
  it('нечисловая калибровка отбрасывается, а не уезжает в порог', () => {
    const state = initialOnsetDetectorState(Number.NaN);

    expect(state.noiseFloorDb).toBeNull();
  });

  it('бесконечная калибровка тоже отбрасывается', () => {
    expect(initialOnsetDetectorState(Number.POSITIVE_INFINITY).noiseFloorDb).toBeNull();
    expect(initialOnsetDetectorState(Number.NEGATIVE_INFINITY).noiseFloorDb).toBeNull();
  });

  it('обычная калибровка сохраняется', () => {
    expect(initialOnsetDetectorState(-42).noiseFloorDb).toBe(-42);
  });
});
