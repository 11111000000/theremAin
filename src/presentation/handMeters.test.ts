import { describe, expect, it } from 'vitest';

import { handMetersView } from '~/presentation/handMeters';

describe('метры правой руки', () => {
  it('полосы: вертикаль = высота ноты, сжатие кулака = громкость', () => {
    const view = handMetersView(
      new Map([
        ['left.height', 0.75],
        ['right.openness', 0.6],
      ]),
    );
    expect(view.pitchPct).toBe(75);
    // Раскрытость 0.6 = сжатие 0.4: полоса наполняется вместе со звуком.
    expect(view.squeezePct).toBe(40);
    expect(view.pitchLabel).toContain('высота');
    expect(view.squeezeLabel).toContain('сжатие');
  });

  it('мусор и отсутствие каналов — нули', () => {
    const view = handMetersView(new Map());
    expect(view.pitchPct).toBe(0);
    expect(view.squeezePct).toBe(0);
  });

  it('значения вне 0…1 зажимаются', () => {
    const view = handMetersView(
      new Map([
        ['left.height', 1.5],
        ['right.openness', -0.2],
      ]),
    );
    expect(view.pitchPct).toBe(100);
    expect(view.squeezePct).toBe(100);
  });
});
