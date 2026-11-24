import { describe, expect, it } from 'vitest';
import {
  NOISE_PERCENTILE,
  estimateNoiseFloorDb,
  recentNoiseSamples,
} from '~/domain/audio/noiseFloor';

describe('оценка уровня шума', () => {
  it('берёт нижний хвост распределения, а не среднее', () => {
    // Тихий фон -40 дБ и один громкий удар -5 дБ.
    const samples = [
      { atMs: 0, db: -40 },
      { atMs: 20, db: -40 },
      { atMs: 40, db: -40 },
      { atMs: 60, db: -40 },
      { atMs: 80, db: -5 },
    ];
    expect(estimateNoiseFloorDb(samples)).toBe(-40);
  });

  it('не уезжает за нижний предел при шуме громче удара', () => {
    const samples = [
      { atMs: 0, db: -30 },
      { atMs: 20, db: -30 },
      { atMs: 40, db: -28 },
      { atMs: 60, db: -6 },
    ];
    const floor = estimateNoiseFloorDb(samples);
    expect(floor).not.toBeNull();
    expect(floor ?? 0).toBeLessThanOrEqual(-28);
  });

  it('пустая история и полная тишина дают null', () => {
    expect(estimateNoiseFloorDb([])).toBeNull();
    expect(
      estimateNoiseFloorDb([
        { atMs: 0, db: Number.NEGATIVE_INFINITY },
        { atMs: 20, db: Number.NEGATIVE_INFINITY },
      ]),
    ).toBeNull();
  });

  it('нечисловые уровни не попадают в оценку', () => {
    const samples = [
      { atMs: 0, db: Number.NaN },
      { atMs: 20, db: -35 },
    ];
    expect(estimateNoiseFloorDb(samples)).toBe(-35);
  });

  it('перцентиль — доля самых тихих замеров', () => {
    // Значение закреплено продуктом (§8.2: нижний хвост — пятая часть).
    expect(NOISE_PERCENTILE).toBe(0.2);
  });

  it('оценка берёт нижний хвост, а не среднее', () => {
    // 10 замеров: 6 тихих (−40) и 4 громких (−10). Нижний хвост — это −40,
    // а среднее по тем же замерам — −28: с порогом от среднего тихие удары
    // (−28 дБ) не дошли бы до порога и пропали бы.
    const samples = Array.from({ length: 10 }, (_, index) => ({
      atMs: index * 20,
      db: index < 6 ? -40 : -10,
    }));

    expect(estimateNoiseFloorDb(samples)).toBe(-40);

    const mean = samples.reduce((sum, sample) => sum + sample.db, 0) / samples.length;
    expect(mean).toBeGreaterThan(-30);
  });

  it('окно отбрасывает замеры старше границы', () => {
    const samples = [
      { atMs: 0, db: -40 },
      { atMs: 500, db: -40 },
      { atMs: 900, db: -40 },
      { atMs: 1000, db: -40 },
    ];
    // Граница окна — 0 мс; замер ровно на границе тоже устарел.
    const recent = recentNoiseSamples(samples, 1000, 1000);
    expect(recent).toHaveLength(3);
    expect(recent[0]?.atMs).toBe(500);
  });
});
