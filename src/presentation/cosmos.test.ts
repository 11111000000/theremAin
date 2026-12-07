import { describe, expect, it } from 'vitest';

import { STAR_COUNT, starField } from '~/presentation/cosmos';

describe('звёздное небо', () => {
  it('один seed — одно небо', () => {
    expect(starField(42)).toEqual(starField(42));
  });

  it('звёзды на экране, с разумными размерами', () => {
    const stars = starField(7);
    expect(stars).toHaveLength(STAR_COUNT);
    for (const star of stars) {
      expect(star.x).toBeGreaterThanOrEqual(0);
      expect(star.x).toBeLessThan(1);
      expect(star.y).toBeGreaterThanOrEqual(0);
      expect(star.y).toBeLessThan(1);
      expect(star.r).toBeGreaterThanOrEqual(0.6);
      expect(star.r).toBeLessThanOrEqual(2.2);
    }
  });

  it('разные seed — разные небеса', () => {
    const skies = new Set(Array.from({ length: 10 }, (_, i) => JSON.stringify(starField(i))));
    expect(skies.size).toBeGreaterThan(1);
  });
});
