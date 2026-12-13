import { describe, expect, it } from 'vitest';

import { echoLabel, echoValues } from '~/presentation/echoToggle';

describe('кнопка эха', () => {
  it('подпись отражает состояние', () => {
    expect(echoLabel(false)).toBe('Эхо: выключено');
    expect(echoLabel(true)).toBe('Эхо: включено');
  });

  it('включённое эхо — пространство, выключенное — сухо', () => {
    const on = echoValues(true);
    expect(on['space.reverb']).toBeGreaterThan(0.2);
    const off = echoValues(false);
    expect(off['space.reverb']).toBeLessThan(0.1);
  });
});
