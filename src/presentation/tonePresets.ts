/**
 * Пресеты тембра: готовые голоса одним тапом (IDEAS §1).
 *
 * Пресет — снапшот части банка: значения живых параметров, без логики.
 * «Как звучит» решает движок; здесь только выбор и применение. Панель
 * стоит рядом с переключателем лада: лад и тембр — два решения о звуке,
 * которые новичок должен принимать чипами, а не двадцатью бегунками.
 *
 * Исключение — шум: `voice.noise` задают ВСЕ пресеты. Снапшот частичный,
 * и без явного нуля шипение от предыдущего пресета («Свирель» с дыханием)
 * перетекало бы в «Синтвейв» — звучало бы как грязь, а не как выбор.
 */

/** Один пресет тембра. */
export type TonePreset = {
  readonly id: string;
  readonly label: string;
  /** Значения параметров банка; рампы движка делают смену плавной. */
  readonly values: Readonly<Record<string, number>>;
};

/** Голоса: классика, ретро, пространство, деревенская флейта. */
export const TONE_PRESETS: readonly TonePreset[] = [
  {
    id: 'classic',
    label: 'Термен',
    values: {
      'voice.timbre': 0.5,
      'tone.cutoff': 4000,
      'tone.resonance': 0.7,
      'voice.vibratoDepth': 0.3,
      'voice.vibratoRate': 5.5,
      'voice.noise': 0.05,
      'space.reverb': 0.15,
      'space.delayTime': 0.25,
      'space.delayFeedback': 0.2,
    },
  },
  {
    id: 'synthwave',
    label: 'Синтвейв',
    values: {
      'voice.timbre': 0.9,
      'tone.cutoff': 8000,
      'tone.resonance': 3,
      'voice.noise': 0,
      'space.reverb': 0.25,
      'space.delayTime': 0.3,
      'space.delayFeedback': 0.35,
    },
  },
  {
    id: 'space',
    label: 'Космос',
    values: {
      'voice.timbre': 0.3,
      'tone.cutoff': 2500,
      'voice.vibratoDepth': 0.15,
      'voice.vibratoRate': 3,
      'voice.noise': 0,
      'space.reverb': 0.6,
      'space.delayTime': 0.5,
      'space.delayFeedback': 0.45,
    },
  },
  {
    id: 'flute',
    label: 'Свирель',
    values: {
      'voice.timbre': 0.2,
      'tone.cutoff': 6000,
      'voice.vibratoDepth': 0.5,
      'voice.vibratoRate': 6,
      'voice.noise': 0.1,
      'space.reverb': 0.2,
    },
  },
];

/** Представление: чипы пресетов, активный — последний применённый. */
export type TonePresetsView = {
  readonly chips: readonly { readonly id: string; readonly label: string; readonly active: boolean }[];
};

export const tonePresetsView = (activeId: string | null): TonePresetsView => ({
  chips: TONE_PRESETS.map((preset) => ({
    id: preset.id,
    label: preset.label,
    active: preset.id === activeId,
  })),
});

export type TonePresetsOptions = {
  /** Применить пресет: вызвать порт для каждого значения. */
  readonly onApply: (preset: TonePreset) => void;
};

export type TonePresetsPanel = {
  readonly element: HTMLElement;
  readonly destroy: () => void;
};

/** Создать панель пресетов. */
export const createTonePresets = (options: TonePresetsOptions): TonePresetsPanel => {
  const root = document.createElement('div');
  root.className = 'presets';
  let activeId: string | null = null;

  const render = (): void => {
    const view = tonePresetsView(activeId);
    const chips = view.chips.map((chip) => {
      const button = document.createElement('button');
      button.type = 'button';
      // Чип — общий стиль проекта (как у лада): одинаковые кнопки
      // одинакового смысла не должны выглядеть по-разному.
      button.className = chip.active ? 'chip chip--active' : 'chip';
      button.textContent = chip.label;
      button.addEventListener('click', () => {
        activeId = chip.id;
        const preset = TONE_PRESETS.find((item) => item.id === chip.id);
        if (preset !== undefined) options.onApply(preset);
        render();
      });
      return button;
    });
    root.replaceChildren(...chips);
  };

  render();

  return {
    element: root,
    destroy: () => {
      root.replaceChildren();
    },
  };
};
