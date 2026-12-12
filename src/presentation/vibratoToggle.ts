/**
 * Кнопка вибрато: «как на скрипке» — плавная модуляция высоты.
 *
 * Вибрато уже есть в банке параметров (`voice.vibratoDepth/Rate`); кнопка
 * просто включает и выключает его одним тапом, не заставляя лезть в
 * пресеты тембра.
 */

/** Глубина скрипичного вибрато, доля шкалы. */
const VIBRATO_ON_DEPTH = 0.35;

/** Частота скрипичного вибрато, Гц: 5–6 Гц — «тёплое», не козлиное. */
const VIBRATO_ON_RATE_HZ = 5.5;

export const vibratoLabel = (on: boolean): string => (on ? 'Вибрато: скрипка' : 'Вибрато: выкл');

import { createIconButton } from '~/presentation/icons';

export type VibratoToggleOptions = {
  /** Применить включение/выключение к звуку (параметры вибрато). */
  readonly onApply: (on: boolean) => void;
  readonly initial?: boolean;
};

export type VibratoToggle = {
  readonly element: HTMLElement;
  readonly destroy: () => void;
};

/** Создать кнопку вибрато. */
export const createVibratoToggle = (options: VibratoToggleOptions): VibratoToggle => {
  let on = options.initial ?? false;

  const button = createIconButton({
    icon: 'vibrato',
    title: vibratoLabel(false),
    onClick: () => {
      on = !on;
      options.onApply(on);
      render();
    },
  });
  const render = (): void => {
    button.title = vibratoLabel(on);
    button.setAttribute('aria-label', button.title);
    button.classList.toggle('iconbtn--active', on);
  };
  button.addEventListener('click', () => {
    on = !on;
    options.onApply(on);
    render();
  });
  render();

  return {
    element: button,
    destroy: () => {
      button.remove();
    },
  };
};


export const VIBRATO_ON_VALUES: Readonly<Record<string, number>> = {
  'voice.vibratoDepth': VIBRATO_ON_DEPTH,
  'voice.vibratoRate': VIBRATO_ON_RATE_HZ,
};

/** Значение выключенного состояния: глубина ноль — модуляции нет. */
export const VIBRATO_OFF_VALUES: Readonly<Record<string, number>> = {
  'voice.vibratoDepth': 0,
};
