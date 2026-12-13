import { describe, expect, it } from 'vitest';

import { handMetersView } from '~/presentation/handMeters';

describe('метры рук', () => {
  it('полосы показывают проценты высоты и смычка', () => {
    const view = handMetersView(
      new Map([
        ['left.height', 0.75],
        ['right.bowSpeed', 0.4],
        ['left.stop', 0.5],
      ]),
    );
    expect(view.leftHeightPct).toBe(75);
    expect(view.rightSpeedPct).toBe(40);
    expect(view.leftStop).toBe(2);
    expect(view.leftLabel).toContain('Левая');
    expect(view.rightLabel).toContain('смычок');
  });

  it('мусор и отсутствие каналов — нули', () => {
    const view = handMetersView(new Map());
    expect(view.leftHeightPct).toBe(0);
    expect(view.rightSpeedPct).toBe(0);
    expect(view.leftStop).toBe(0);
  });

  it('значения вне 0…1 зажимаются', () => {
    const view = handMetersView(
      new Map([
        ['left.height', 1.5],
        ['right.bowSpeed', -0.2],
      ]),
    );
    expect(view.leftHeightPct).toBe(100);
    expect(view.rightSpeedPct).toBe(0);
  });
});
