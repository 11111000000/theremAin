import { describe, expect, it } from 'vitest';

import { estimateTempo, MAX_INTERVAL_MS, MIN_INTERVAL_MS } from '~/domain/timing/tempo';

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

  it('отбраковывает интервал короче 100 мс (дребезг)', () => {
    // Интервалы 80 (дребезг), 500, 500.
    const estimate = estimateTempo([0, 80, 580, 1080]);
    expect(estimate.intervalsMs).toEqual([500, 500]);
    expect(estimate.bpm).toBe(120);
    expect(estimate.confidence).toBeCloseTo(2 / 3, 6);
  });

  it('граница 100 мс проходит, 99.9 мс — нет', () => {
    expect(MIN_INTERVAL_MS).toBe(100);
    expect(estimateTempo([0, 100, 200]).intervalsMs).toEqual([100, 100]);
    expect(estimateTempo([0, 100, 200]).bpm).toBe(600);
    expect(estimateTempo([0, 99.9]).bpm).toBeNull();
  });

  it('шестнадцатые при 120 BPM (125 мс) не отбраковываются', () => {
    // Шестнадцатая при 120 BPM = 125 мс; рефрактер детектора 120 мс,
    // поэтому такой интервал — законный ритм, а не дребезг.
    const taps = [0, 125, 250, 375, 500];
    const estimate = estimateTempo(taps);
    expect(estimate.intervalsMs).toEqual([125, 125, 125, 125]);
    expect(estimate.bpm).toBeCloseTo(480, 6);
    expect(estimate.confidence).toBe(1);
  });

  it('граница 2000 мс проходит, 2000.1 мс — нет', () => {
    expect(MAX_INTERVAL_MS).toBe(2000);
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
    const estimate = estimateTempo([0, 50]);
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

  it('окно нулевой длины не даёт темпа, но уверенность данных сохраняется', () => {
    const estimate = estimateTempo([0, 500, 1000], 0);
    expect(estimate.bpm).toBeNull();
    expect(estimate.intervalsMs).toEqual([]);
    // Уверенность — свойство данных, а не окна: пустое окно не делает
    // нажатия менее ровными.
    expect(estimate.confidence).toBe(1);
  });
});
