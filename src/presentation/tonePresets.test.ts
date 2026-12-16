import { describe, expect, it } from 'vitest';

import { createDefaultParamBank } from '~/domain/params/bank';
import { TONE_PRESETS, tonePresetsView } from '~/presentation/tonePresets';

describe('пресеты тембра', () => {
  it('все значения пресетов лежат в диапазонах банка', () => {
    const bank = createDefaultParamBank();
    for (const preset of TONE_PRESETS) {
      for (const [id, value] of Object.entries(preset.values)) {
        const spec = bank.get(id);
        expect(spec, `${preset.id}:${id}`).toBeDefined();
        expect(value, `${preset.id}:${id}`).toBeGreaterThanOrEqual(spec?.min ?? Number.NEGATIVE_INFINITY);
        expect(value, `${preset.id}:${id}`).toBeLessThanOrEqual(spec?.max ?? Number.POSITIVE_INFINITY);
      }
    }
  });

  it('пресеты реально различаются', () => {
    for (let i = 0; i < TONE_PRESETS.length; i += 1) {
      for (let j = i + 1; j < TONE_PRESETS.length; j += 1) {
        const first = TONE_PRESETS[i];
        const second = TONE_PRESETS[j];
        expect(first?.values).not.toEqual(second?.values);
      }
    }
  });

  it('каждый пресет задаёт тембр — иначе это не тембр', () => {
    for (const preset of TONE_PRESETS) {
      expect(preset.values['voice.timbre']).toBeDefined();
    }
  });

  it('каждый пресет задаёт шум явно — иначе шипение перетекает между пресетами', () => {
    for (const preset of TONE_PRESETS) {
      expect(preset.values['voice.noise'], preset.id).toBeDefined();
    }
  });

  it('чипы: подписи читаются, активный один', () => {
    const view = tonePresetsView('classic');
    expect(view.chips.map((chip) => chip.label)).toEqual(['Термен', 'Синтвейв', 'Космос', 'Свирель']);
    expect(view.chips.filter((chip) => chip.active)).toHaveLength(1);
    expect(tonePresetsView(null).chips.every((chip) => !chip.active)).toBe(true);
  });
});
