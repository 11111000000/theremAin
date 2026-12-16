import { describe, expect, it } from 'vitest';

import { HAND_EDGES, handMetrics, handMetricsText, mirroredX } from '~/presentation/cameraPanel';

describe('панель камеры', () => {
  it('метрики читаются из осей камеры', () => {
    const metrics = handMetrics(new Map([
      ['right.height', 0.4],
      ['right.depth', 0.7],
      ['right.openness', 0.2],
      ['right.bowSpeed', 0.6],
      ['right.vibratoDepth', 0.2],
      ['right.vibratoRate', 5.5],
    ]));

    expect(metrics.height).toBe(0.4);
    expect(metrics.depth).toBe(0.7);
    expect(metrics.openness).toBe(0.2);
    expect(metrics.bowSpeed).toBe(0.6);
    expect(metrics.vibratoDepth).toBe(0.2);
    expect(metrics.vibratoRate).toBe(5.5);
    expect(metrics.present).toBe(true);
  });

  it('без каналов метрики нулевые, руки нет', () => {
    const metrics = handMetrics(new Map());
    expect(metrics.height).toBe(0);
    expect(metrics.present).toBe(false);
  });

  it('текст показывает обе руки, раскрытость и вибрато', () => {
    const text = handMetricsText(new Map([
      ['right.openness', 0.5],
      ['right.vibratoDepth', 0.2],
      ['right.vibratoRate', 5.5],
      ['left.height', 0.7],
    ]));

    expect(text).toContain('П');
    expect(text).toContain('Л');
    expect(text).toContain('open 0.50');
    expect(text).toContain('vib 0.20@5.50');
  });

  it('видео зеркалится: движение влево остаётся движением влево', () => {
    expect(mirroredX(0.2)).toBeCloseTo(0.8);
    expect(mirroredX(0.5)).toBeCloseTo(0.5);
  });

  it('скелет кисти связывает 21 точку в 21 ребро', () => {
    expect(HAND_EDGES).toHaveLength(21);
    const indices = new Set(HAND_EDGES.flat());
    expect(Math.min(...indices)).toBe(0);
    expect(Math.max(...indices)).toBe(20);
  });
});
