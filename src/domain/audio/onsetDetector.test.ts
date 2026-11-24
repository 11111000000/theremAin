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
/** Кадры анализатора в браузере — 50 Гц. */
const FRAME_MS = 20;

/**
 * Поток кадров: фон, поверх — удары-пики с экспоненциальным затуханием.
 * Ровно тот поток, на котором прежний детектор терял удары и давал ложные
 * срабатывания.
 */
const stream = (ioiMs: number, decayMs: number, hits: number): LevelFrame[] => {
  const frames: LevelFrame[] = [];
  const lastHitMs = 100 + (hits - 1) * ioiMs;
  for (let t = 0; t <= lastHitMs + decayMs + 200; t += FRAME_MS) {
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
          // Удар пойман в кадре атаки: не раньше удара и не позже следующего
          // кадра анализатора.
          expect(onset.atMs).toBeGreaterThanOrEqual(hitMs);
          expect(onset.atMs).toBeLessThanOrEqual(hitMs + FRAME_MS);
        });
      });
    }
  }

  it('затухание не даёт ложных срабатываний между ударами', () => {
    const { onsets } = run(stream(500, 300, 8));

    expect(onsets).toHaveLength(8);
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
    expect(onsets[0]?.atMs).toBe(100);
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
    expect(onsets[0]?.atMs).toBe(20);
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
    expect(onsets[0]?.atMs).toBe(10 * FRAME_MS);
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
    expect(selfs[0]?.atMs).toBe(100);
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
    expect(onsets[0]?.atMs).toBe(100);
  });

  it('два удара на расстоянии 150 мс → два срабатывания', () => {
    const { onsets } = run([
      levelDb(-34, 0),
      levelDb(-6, 100),
      levelDb(-34, 220),
      levelDb(-6, 250),
    ]);

    expect(onsets).toHaveLength(2);
    expect(onsets[1]?.atMs).toBe(250);
  });

  it('шестнадцатая при 120 BPM (интервал 125 мс) не съедается рефрактером', () => {
    const { onsets } = run(stream(125, 120, 8));

    expect(onsets).toHaveLength(8);
  });

  it('рефрактер по умолчанию — 120 мс (§8.2)', () => {
    expect(DEFAULT_ONSET_TUNE.minTransMs).toBe(120);
  });
});
