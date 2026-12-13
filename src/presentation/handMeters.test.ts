import { describe, expect, it } from 'vitest';

import { handMetersView } from '~/presentation/handMeters';

describe('метры правой руки', () => {
  it('полосы: вертикаль = высота ноты, горизонталь-скорость = смычок', () => {
    const view = handMetersView(
      new Map([
        ['right.height', 0.75],
        ['right.bowSpeed', 0.4],
      ]),
    );
    expect(view.pitchPct).toBe(75);
    expect(view.bowPct).toBe(40);
    expect(view.pitchLabel).toContain('высота');
    expect(view.bowLabel).toContain('смычок');
  });

  it('мусор и отсутствие каналов — нули', () => {
    const view = handMetersView(new Map());
    expect(view.pitchPct).toBe(0);
    expect(view.bowPct).toBe(0);
  });

  it('значения вне 0…1 зажимаются', () => {
    const view = handMetersView(
      new Map([
        ['right.height', 1.5],
        ['right.bowSpeed', -0.2],
      ]),
    );
    expect(view.pitchPct).toBe(100);
    expect(view.bowPct).toBe(0);
  });
});
