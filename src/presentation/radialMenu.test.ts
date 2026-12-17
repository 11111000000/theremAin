import { describe, expect, it } from 'vitest';

import { radialMenuLayout } from '~/presentation/radialMenu';

describe('круговое меню', () => {
  it('пункты расходятся по кругу: первый сверху, остальные по часовой', () => {
    const spots = radialMenuLayout(5, 116);
    expect(spots).toHaveLength(5);
    // Первый — строго сверху от центра кнопки.
    expect(spots[0]).toEqual({ x: 0, y: -116 });
    // Все на одном радиусе, и сумма векторов почти ноль (равномерно).
    let sumX = 0;
    let sumY = 0;
    for (const spot of spots) {
      sumX += spot.x;
      sumY += spot.y;
      const radius = Math.hypot(spot.x, spot.y);
      expect(radius).toBeGreaterThan(100);
      expect(radius).toBeLessThan(130);
    }
    expect(Math.abs(sumX)).toBeLessThan(2);
    expect(Math.abs(sumY)).toBeLessThan(2);
  });

  it('один пункт не делит круг: он просто сверху; радиус настраивается', () => {
    expect(radialMenuLayout(1, 116)).toEqual([{ x: 0, y: -116 }]);
    expect(radialMenuLayout(0, 116)).toHaveLength(1);
    expect(radialMenuLayout(1, 84)).toEqual([{ x: 0, y: -84 }]);
  });
});
