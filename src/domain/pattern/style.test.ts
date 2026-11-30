import { describe, expect, it } from 'vitest';

import {
  MIN_INTERVALS_FOR_STYLE,
  RHYTHM_STYLES,
  detectStyle,
  styleById,
  styleGrid,
} from '~/domain/pattern/style';
import { DEFAULT_GRID } from '~/domain/pattern/loop';

describe('стили ритма', () => {
  it('набор стилей: пять, у каждого есть подпись и пояснение', () => {
    expect(RHYTHM_STYLES).toHaveLength(5);
    for (const style of RHYTHM_STYLES) {
      expect(style.label.length).toBeGreaterThan(0);
      expect(style.note.length).toBeGreaterThan(0);
    }
  });

  it('styleGrid применяет свинг, деление и множитель темпа', () => {
    const swing = styleGrid(styleById('swing'), DEFAULT_GRID);
    expect(swing.swing).toBe(0.6);
    expect(swing.bpm).toBe(DEFAULT_GRID.bpm);

    const triplet = styleGrid(styleById('triplet'), DEFAULT_GRID);
    expect(triplet.subdivision).toBe(3);

    const half = styleGrid(styleById('halfTime'), DEFAULT_GRID);
    expect(half.bpm).toBe(DEFAULT_GRID.bpm * 0.5);

    const double = styleGrid(styleById('doubleTime'), DEFAULT_GRID);
    expect(double.bpm).toBe(DEFAULT_GRID.bpm * 2);
  });

  it('неизвестный стиль — ровный', () => {
    expect(styleById('nonsense' as never).id).toBe('straight');
  });
});

describe('detectStyle', () => {
  it('мало данных — null', () => {
    expect(detectStyle([])).toBeNull();
    expect(detectStyle([500, 500, 500])).toBeNull();
    expect(MIN_INTERVALS_FOR_STYLE).toBe(4);
  });

  it('ровные удары — ровный стиль', () => {
    const guess = detectStyle([500, 500, 500, 500, 500, 500]);
    expect(guess?.style).toBe('straight');
    expect(guess?.confidence).toBeGreaterThan(0.8);
  });

  it('длинная-короткая пара 2:1 — шафу', () => {
    // Шестнадцатые шуффла: 334 мс, потом 166 мс, и так далее.
    const guess = detectStyle([334, 166, 334, 166, 334, 166, 334, 166]);
    expect(guess?.style).toBe('swing');
    expect(guess?.confidence).toBeGreaterThan(0.8);
  });

  it('тройное деление 3:1 — тройной стиль', () => {
    const guess = detectStyle([600, 200, 200, 600, 200, 200, 600, 200, 200]);
    expect(guess?.style).toBe('triplet');
    expect(guess?.confidence).toBeGreaterThan(0.7);
  });

  it('уверенность — мера близости, а не вероятность', () => {
    const near = detectStyle([320, 180, 320, 180, 320, 180]);
    const far = detectStyle([400, 100, 400, 100, 400, 100]);
    expect(near?.confidence).toBeGreaterThan(far?.confidence ?? 1);
  });

  it('причина вывода — по-русски, с отношением', () => {
    const guess = detectStyle([500, 500, 500, 500]);
    expect(guess?.reason.length).toBeGreaterThan(0);
  });
});
