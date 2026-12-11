import { describe, expect, it } from 'vitest';

import { VIBRATO_OFF_VALUES, VIBRATO_ON_VALUES, vibratoLabel } from '~/presentation/vibratoToggle';

describe('кнопка вибрато', () => {
  it('подпись переключается: скрипка ↔ выкл', () => {
    expect(vibratoLabel(false)).toBe('Вибрато: выкл');
    expect(vibratoLabel(true)).toBe('Вибрато: скрипка');
  });

  it('включённое вибрато — скрипичные глубина и частота', () => {
    expect(VIBRATO_ON_VALUES['voice.vibratoDepth']).toBe(0.35);
    expect(VIBRATO_ON_VALUES['voice.vibratoRate']).toBe(5.5);
  });

  it('выключенное вибрато — глубина ноль', () => {
    expect(VIBRATO_OFF_VALUES['voice.vibratoDepth']).toBe(0);
  });
});
