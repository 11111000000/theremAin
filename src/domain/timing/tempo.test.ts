import { describe, expect, it } from 'vitest';

import { estimateTempo } from '~/domain/timing/tempo';

describe('estimateTempo', () => {
  it('ровный темп 120 BPM: интервал 500 мс', () => {
    const estimate = estimateTempo([0, 500, 1000, 1500, 2000]);
    expect(estimate.bpm).toBe(120);
    expect(estimate.intervalsMs).toEqual([500, 500, 500, 500]);
    expect(estimate.confidence).toBe(1);
  });

  it('ускорение: интервал 400 мс → 150 BPM', () => {
    expect(estimateTempo([0, 400, 800, 1200]).bpm).toBe(150);
  });

  it('замедление: интервал 600 мс → 100 BPM', () => {
    expect(estimateTempo([0, 600, 1200, 1800]).bpm).toBe(100);
  });

  it('берёт медиану, а не среднее', () => {
    // Интервалы 200, 400, 700, 800: медиана 550, среднее 525.
    const estimate = estimateTempo([0, 200, 600, 1300, 2100]);
    expect(estimate.bpm).toBeCloseTo(60000 / 550, 6);
  });

  it('отбраковывает интервал короче 150 мс (дребезг)', () => {
    // Интервалы 100 (дребезг), 500, 500.
    const estimate = estimateTempo([0, 100, 600, 1100]);
    expect(estimate.intervalsMs).toEqual([500, 500]);
    expect(estimate.bpm).toBe(120);
    expect(estimate.confidence).toBeCloseTo(2 / 3, 6);
  });

  it('граница 150 мс проходит, 149.9 мс — нет', () => {
    expect(estimateTempo([0, 150, 300]).intervalsMs).toEqual([150, 150]);
    expect(estimateTempo([0, 150, 300]).bpm).toBe(400);
    expect(estimateTempo([0, 149.9]).bpm).toBeNull();
  });

  it('граница 2000 мс проходит, 2000.1 мс — нет', () => {
    expect(estimateTempo([0, 2000]).bpm).toBe(30);
    expect(estimateTempo([0, 2000.1]).bpm).toBeNull();
  });

  it('bpm = null при недостатке данных', () => {
    const empty = estimateTempo([]);
    expect(empty.bpm).toBeNull();
    expect(empty.intervalsMs).toEqual([]);
    expect(empty.confidence).toBe(0);

    const single = estimateTempo([500]);
    expect(single.bpm).toBeNull();
    expect(single.confidence).toBe(0);
  });

  it('нажатия не по возрастанию отбраковываются', () => {
    const estimate = estimateTempo([1000, 500]);
    expect(estimate.bpm).toBeNull();
    expect(estimate.intervalsMs).toEqual([]);
    expect(estimate.confidence).toBe(0);
  });

  it('уверенность падает вместе с отбракованными интервалами', () => {
    const estimate = estimateTempo([0, 100]);
    expect(estimate.confidence).toBe(0);
    expect(estimate.bpm).toBeNull();
  });

  it('окно ограничивает число принятых интервалов', () => {
    // Интервалы 300, 400, 500, 600, 700; окно 2 → последние два.
    const estimate = estimateTempo([0, 300, 700, 1200, 1800, 2500], 2);
    expect(estimate.intervalsMs).toEqual([600, 700]);
    expect(estimate.bpm).toBeCloseTo(60000 / 650, 6);
  });

  it('окно по умолчанию — 8 последних интервалов', () => {
    const taps = Array.from({ length: 13 }, (_, i) => i * 500);
    const estimate = estimateTempo(taps);
    expect(estimate.intervalsMs).toHaveLength(8);
    expect(estimate.bpm).toBe(120);
  });

  it('окно нулевой длины не даёт темпа', () => {
    const estimate = estimateTempo([0, 500, 1000], 0);
    expect(estimate.bpm).toBeNull();
    expect(estimate.intervalsMs).toEqual([]);
  });
});
