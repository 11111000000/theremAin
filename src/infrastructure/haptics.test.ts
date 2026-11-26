import { afterEach, describe, expect, it, vi } from 'vitest';

import { pulseHaptic } from '~/infrastructure/haptics';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('pulseHaptic', () => {
  it('сила масштабирует длительность пульса', () => {
    const vibrate = vi.fn();
    vi.stubGlobal('navigator', { vibrate });

    pulseHaptic(0);
    pulseHaptic(1);

    expect(vibrate).toHaveBeenNthCalledWith(1, 8);
    expect(vibrate).toHaveBeenNthCalledWith(2, 25);
  });

  it('битая сила — минимальный пульс, отсутствие API — тишина', () => {
    const vibrate = vi.fn();
    vi.stubGlobal('navigator', { vibrate });
    pulseHaptic(Number.NaN);
    expect(vibrate).toHaveBeenCalledWith(8);

    vi.stubGlobal('navigator', {});
    expect(() => pulseHaptic(0.5)).not.toThrow();
  });
});
