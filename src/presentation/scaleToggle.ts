/**
 * Переключатель лада: «свободно / в лад» прямо над игрой (IDEAS §1).
 *
 * Два ряда чипов: лад и тоника (тоника видна только когда лад выбран).
 * Чистая функция — что показать, DOM — как показать. Логика прилипания —
 * в домене; холдер — в application; здесь только выбор.
 */

import type { ScaleKind, ScaleSetting } from '~/domain/audio/scale';
import { SCALES } from '~/domain/audio/scale';

/** Кнопка чипа. */
export type ChipView = {
  readonly value: string;
  readonly label: string;
  readonly active: boolean;
};

export type ScaleToggleView = {
  readonly kinds: readonly ChipView[];
  readonly tonics: readonly ChipView[];
  /** Тоники показываются только когда лад выбран. */
  readonly tonicVisible: boolean;
};

const KIND_LABELS: Record<ScaleKind, string> = {
  free: 'Свободно',
  chromatic: 'Хроматика',
  pentatonic: 'Пентатоника',
  major: 'Мажор',
  minor: 'Минор',
};

// Порядок — по частоте выбора: пентатоника (дефолт), хроматика, свободно.
const KIND_ORDER: readonly ScaleKind[] = ['pentatonic', 'chromatic', 'free', 'major', 'minor'];

/** Тоники: до, ре, ми, фа, соль, ля, си — семь хватит. */
export const TONICS: readonly { readonly tonic: number; readonly label: string }[] = [
  { tonic: 0, label: 'до' },
  { tonic: 2, label: 'ре' },
  { tonic: 4, label: 'ми' },
  { tonic: 5, label: 'фа' },
  { tonic: 7, label: 'соль' },
  { tonic: 9, label: 'ля' },
  { tonic: 11, label: 'си' },
];

export const scaleToggleView = (setting: ScaleSetting): ScaleToggleView => {
  return {
    kinds: KIND_ORDER.map((kind) => ({
      value: kind,
      label: KIND_LABELS[kind],
      active: setting.kind === kind,
    })),
    tonics: TONICS.map(({ tonic, label }) => ({
      value: String(tonic),
      label,
      active: setting.kind !== 'free' && setting.tonic === tonic,
    })),
    tonicVisible: setting.kind !== 'free' && SCALES[setting.kind] !== undefined,
  };
};

export type ScaleToggleOptions = {
  /** Живой холдер: тот же, что читает адаптер микрофона. */
  readonly holder: {
    readonly get: () => ScaleSetting;
    readonly set: (setting: ScaleSetting) => void;
  };
  /** Сохранить выбор (переживает перезагрузку). */
  readonly save: (setting: ScaleSetting) => void;
};

export type ScaleToggle = {
  readonly element: HTMLElement;
  /** Перерисовать чипы: лад сменили не через чипы (например, из меню). */
  readonly refresh: () => void;
  readonly destroy: () => void;
};

const chip = (label: string, active: boolean): HTMLButtonElement => {
  const node = document.createElement('button');
  node.type = 'button';
  node.className = active ? 'chip chip--active' : 'chip';
  node.textContent = label;
  return node;
};

/** Создать переключатель лада. */
export const createScaleToggle = (options: ScaleToggleOptions): ScaleToggle => {
  const root = document.createElement('div');
  root.className = 'scaleToggle';
  const kinds = document.createElement('div');
  kinds.className = 'scaleToggle__row';
  const tonics = document.createElement('div');
  tonics.className = 'scaleToggle__row';
  root.append(kinds, tonics);

  const render = (): void => {
    const setting = options.holder.get();
    const view = scaleToggleView(setting);
    for (const [container, chips] of [
      [kinds, view.kinds],
      [tonics, view.tonics],
    ] as const) {
      const nodes = chips.map((item) => {
        const button = chip(item.label, item.active);
        button.addEventListener('click', () => {
          const next: ScaleSetting = container === kinds
            ? { kind: item.value as ScaleKind, tonic: options.holder.get().tonic }
            : { kind: options.holder.get().kind, tonic: Number(item.value) };
          options.holder.set(next);
          options.save(next);
          render();
        });
        return button;
      });
      container.replaceChildren(...nodes);
    }
    tonics.style.display = view.tonicVisible ? '' : 'none';
  };

  render();

  return {
    element: root,
    refresh: render,
    destroy: () => {
      root.replaceChildren();
    },
  };
};
