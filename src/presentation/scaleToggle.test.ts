import { describe, expect, it } from 'vitest';

import { scaleToggleView } from '~/presentation/scaleToggle';

describe('представление переключателя лада', () => {
  it('свободно: чипы ладов, тоники скрыты', () => {
    const view = scaleToggleView({ kind: 'free', tonic: 0 });
    expect(view.kinds.map((chip) => chip.label)).toEqual([
      'Свободно',
      'Пентатоника',
      'Мажор',
      'Минор',
    ]);
    expect(view.kinds[0]?.active).toBe(true);
    expect(view.tonicVisible).toBe(false);
  });

  it('пентатоника от соль: активные чипы лада и тоники', () => {
    const view = scaleToggleView({ kind: 'pentatonic', tonic: 7 });
    expect(view.kinds.find((chip) => chip.value === 'pentatonic')?.active).toBe(true);
    expect(view.tonicVisible).toBe(true);
    expect(view.tonics.find((chip) => chip.value === '7')).toMatchObject({ active: true, label: 'соль' });
  });
});
