import { describe, expect, it } from 'vitest';

import { HAND_EDGES, handMetrics, mirroredX } from '~/presentation/cameraPanel';

describe('панель камеры', () => {
  it('метрики читаются из осей камеры', () => {
    const metrics = handMetrics(new Map([
      ['hand.height', 0.4],
      ['hand.depth', 0.7],
      ['hand.openness', 0.2],
      ['hand.presence', 1],
    ]));

    expect(metrics.height).toBe(0.4);
    expect(metrics.depth).toBe(0.7);
    expect(metrics.openness).toBe(0.2);
    expect(metrics.present).toBe(true);
  });

  it('без каналов метрики нулевые, руки нет', () => {
    const metrics = handMetrics(new Map());
    expect(metrics.height).toBe(0);
    expect(metrics.present).toBe(false);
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
