import { describe, expect, it } from 'vitest';

import { scaleToggleView } from '~/presentation/scaleToggle';

describe('представление переключателя лада', () => {
  it('чипы ладов идут в порядке частоты выбора', () => {
    const view = scaleToggleView({ kind: 'free', tonic: 0 });
    expect(view.kinds.map((chip) => chip.label)).toEqual([
      'Пентатоника',
      'Хроматика',
      'Свободно',
      'Мажор',
      'Минор',
    ]);
    expect(view.kinds.map((chip) => chip.active)).toEqual([
      false,
      false,
      true,
      false,
      false,
    ]);
    expect(view.tonicVisible).toBe(false);
  });

  it('хроматика — дискретно, но без строя', () => {
    const view = scaleToggleView({ kind: 'chromatic', tonic: 0 });
    expect(view.kinds.find((chip) => chip.value === 'chromatic')?.active).toBe(true);
    expect(view.tonicVisible).toBe(true);
  });

  it('пентатоника от соль: активные чипы лада и тоники', () => {
    const view = scaleToggleView({ kind: 'pentatonic', tonic: 7 });
    expect(view.kinds.find((chip) => chip.value === 'pentatonic')?.active).toBe(true);
    expect(view.tonicVisible).toBe(true);
    expect(view.tonics.find((chip) => chip.value === '7')).toMatchObject({ active: true, label: 'соль' });
  });
});
