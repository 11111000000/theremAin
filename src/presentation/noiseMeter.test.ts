import { describe, expect, it } from 'vitest';

import { noiseMeterView } from '~/presentation/noiseMeter';

describe('шумомер', () => {
  it('фон не измерен — честный текст без подсказки', () => {
    const view = noiseMeterView(new Map([['mic.level', 0]]));
    expect(view.noiseText).toBe('фон ещё не измерен');
    expect(view.hintText).toBe('');
  });

  it('тихая комната — только значение фона', () => {
    const view = noiseMeterView(new Map([['mic.noise', 0.15], ['mic.level', 0.4]]));
    expect(view.noiseText).toBe('фон: −51 дБ');
    expect(view.hintText).toBe('');
  });

  it('громкий фон — подсказка калибровки', () => {
    const view = noiseMeterView(new Map([['mic.noise', 0.7], ['mic.level', 0.4]]));
    expect(view.hintText).toContain('шумно');
  });
});
