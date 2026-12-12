/**
 * Панель режимов двух рук: «Термен» и «Виолончель».
 *
 * Термен (классика, по умолчанию для новичка): правая рука влево-вправо —
 * высота, мелкими движениями по ступеням лада; левая ближе/дальше —
 * громкость; дрожь левой руки — вибрато. Виолончель: левая вверх-вниз —
 * высота, правая — смычок (громкость и яркость от скорости).
 *
 * Оба режима — НАБОРЫ ПРИВЯЗОК, а не код: панель сохраняет прежний набор,
 * подмешивает режим и возвращает его при выключении. Дискретность решает
 * переключатель лада — панель её не трогает.
 */

import type { Binding } from '~/domain/binding/types';
import type { ParamId } from '~/domain/params/types';
import { createIconButton } from '~/presentation/icons';
import type { IconName } from '~/presentation/icons';

/** Приоритет привязок режимов: выше старых инструментальных профилей. */
export const CELLO_PRIORITY = 30;

/** Параметры голоса, которые забирают режимы. */
const VOICE_TARGETS: readonly string[] = [
  'voice.pitch',
  'voice.level',
  'voice.vibratoDepth',
  'voice.vibratoRate',
  'voice.noise',
  'tone.cutoff',
];

/** Фабрика привязки режима: одинаковая запись для обоих наборов. */
const makeBinding = (
  prefix: string,
  channel: string,
  target: string,
  transform: Binding['transform'],
  priority: number,
): Binding => ({
  id: `${prefix}.${channel}->${target}`,
  source: 'camera',
  channel,
  target,
  transform,
  enabled: true,
  priority,
});

/** Набор виолончели: левая — пальцы, правая — смычок. */
export const celloBindings = (): readonly Binding[] => [
  makeBinding('cello', 'left.height', 'voice.pitch', { invert: false, curve: 'linear', deadzone: 0, gain: 1, clamp: true }, CELLO_PRIORITY),
  makeBinding('cello', 'right.bowSpeed', 'voice.level', { invert: false, curve: 'linear', deadzone: 0.02, gain: 1, clamp: true }, CELLO_PRIORITY),
  makeBinding('cello', 'right.bowSpeed', 'tone.cutoff', { invert: false, curve: 'linear', deadzone: 0.02, gain: 0.55, clamp: true }, CELLO_PRIORITY - 25),
  makeBinding('cello', 'right.bowSpeed', 'voice.noise', { invert: false, curve: 'linear', deadzone: 0.02, gain: 0.4, clamp: true }, CELLO_PRIORITY - 25),
  makeBinding('cello', 'left.vibratoDepth', 'voice.vibratoDepth', { invert: false, curve: 'linear', deadzone: 0, gain: 1, clamp: true }, CELLO_PRIORITY),
  makeBinding('cello', 'left.vibratoRate', 'voice.vibratoRate', { invert: false, curve: 'linear', deadzone: 0, gain: 1, clamp: true }, CELLO_PRIORITY),
];

/**
 * Окно высоты термена, MIDI: две октавы от C3 до C5.
 *
 * Весь диапазон оси — это ~49 полутонов: рука на сантиметр «прыгает» на
 * полтоны-полтора, и играть невозможно. Окно в две октавы означает: полный
 * размах руки — две октавы, сантиметр — примерно ступень. Дискретность
 * решает лад, окно — плотность.
 */
export const THEREMIN_SPAN = { min: 48, max: 72 } as const;

/** Набор термена: правая влево-вправо — высота, левая ближе/дальше — звук. */
export const thereminBindings = (): readonly Binding[] => [
  makeBinding('theremin', 'right.x', 'voice.pitch', { invert: false, curve: 'linear', deadzone: 0, gain: 1, clamp: true, span: { ...THEREMIN_SPAN } }, CELLO_PRIORITY),
  makeBinding('theremin', 'left.depth', 'voice.level', { invert: false, curve: 'linear', deadzone: 0.05, gain: 1, clamp: true }, CELLO_PRIORITY),
  makeBinding('theremin', 'right.bowSpeed', 'tone.cutoff', { invert: false, curve: 'linear', deadzone: 0.02, gain: 0.55, clamp: true }, CELLO_PRIORITY - 25),
  makeBinding('theremin', 'left.vibratoDepth', 'voice.vibratoDepth', { invert: false, curve: 'linear', deadzone: 0, gain: 1, clamp: true }, CELLO_PRIORITY),
  makeBinding('theremin', 'left.vibratoRate', 'voice.vibratoRate', { invert: false, curve: 'linear', deadzone: 0, gain: 1, clamp: true }, CELLO_PRIORITY),
];

/** Режим панели. */
export type ThereminMode = 'cello' | 'theremin';

/** Привязки режима. */
export const bindingsForMode = (mode: ThereminMode): readonly Binding[] =>
  mode === 'cello' ? celloBindings() : thereminBindings();

/** Подмешать набор режима к прежним привязкам. */
export const mergeModeBindings = (prev: readonly Binding[], mode: ThereminMode): readonly Binding[] => {
  const kept = prev.filter((binding) => !VOICE_TARGETS.includes(binding.target));
  return [...kept, ...bindingsForMode(mode)];
};

/** Подмешать набор виолончели (совместимость со старым именем). */
export const mergeCelloBindings = (prev: readonly Binding[]): readonly Binding[] =>
  mergeModeBindings(prev, 'cello');

/** Подсказка режима: короткие строки, по одной на роль руки. */
export const modeHints = (mode: ThereminMode): readonly string[] =>
  mode === 'cello'
    ? [
        'Левая рука вверх-вниз — высота.',
        'Правая движется — смычок: громкость и яркость.',
        'Дрожь левой руки — вибрато.',
      ]
    : [
        'Правая рука влево-вправо — высота.',
        'Левая ближе/дальше — громкость.',
        'Дрожь левой руки — вибрато.',
        'Лад над сценой: дискретно или свободно.',
      ];

/** Портаменто термена, с: короче виолончельного — отклик мгновенный. */
export const THEREMIN_GLIDE_S = 0.04;

/** Портаменто виолончели, с: дольше — «тянется». */
export const CELLO_GLIDE_S = 0.08;

/** Частота вибрато, Гц: 5…6 Гц — классика обоих режимов. */
const MODE_VIBRATO_HZ = 5.5;

/** Значения по умолчанию, которые режимы меняют и возвращают. */
const DEFAULT_GLIDE_S = 0.015;
const DEFAULT_VIBRATO_HZ = 5;

const ICON_BY_MODE: Record<ThereminMode, IconName> = {
  cello: 'cello',
  theremin: 'theremin',
};

const TITLE_BY_MODE: Record<ThereminMode, string> = {
  cello: 'Виолончель: левая вверх-вниз — высота, правая — смычок',
  theremin: 'Термен: правая влево-вправо — высота, левая ближе/дальше — громкость',
};

export type TwoHandsPanelOptions = {
  readonly session: {
    readonly bindings: () => readonly Binding[];
    readonly setBindings: (bindings: readonly Binding[]) => void;
    readonly state: () => { readonly sources: ReadonlyMap<string, boolean> };
    readonly startSource: (sourceId: string) => Promise<void>;
  };
  /** Порт: режимам нужны портаменто и живое вибрато. */
  readonly port: {
    readonly applyParam: (id: ParamId, value: number) => void;
  };
  /**
   * Разбудить звук ДО включения режима: движок создаётся лениво
   * (autoplay policy), и кнопка режима — жест пользователя.
   */
  readonly onStart?: () => void | Promise<void>;
};

export type TwoHandsPanel = {
  readonly element: HTMLElement;
  readonly destroy: () => void;
};

const el = (tag: string, className?: string): HTMLElement => {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  return node;
};

/**
 * Создать панель режимов. Режимы переключаются иконками; активная —
 * подсвечена, повторный клик по активной выключает её.
 */
export const createTwoHandsPanel = (options: TwoHandsPanelOptions): TwoHandsPanel => {
  const { session, port } = options;

  const root = el('div', 'theremin');
  const modes = el('div', 'theremin__modes');

  let activeMode: ThereminMode | null = null;
  let savedBindings: readonly Binding[] | null = null;
  /** Активация идёт: клики до её конца не должны дублировать старт. */
  let activating = false;

  const applyMode = (mode: ThereminMode): void => {
    port.applyParam('voice.glide', mode === 'cello' ? CELLO_GLIDE_S : THEREMIN_GLIDE_S);
    port.applyParam('voice.vibratoRate', MODE_VIBRATO_HZ);
    session.setBindings(mergeModeBindings(savedBindings ?? session.bindings(), mode));
  };

  const restore = (): void => {
    if (savedBindings !== null) session.setBindings(savedBindings);
    savedBindings = null;
    port.applyParam('voice.glide', DEFAULT_GLIDE_S);
    port.applyParam('voice.vibratoRate', DEFAULT_VIBRATO_HZ);
    activeMode = null;
  };

  const buttons = new Map<ThereminMode, HTMLButtonElement>();

  const render = (): void => {
    for (const mode of ['cello', 'theremin'] as const) {
      const button = buttons.get(mode);
      if (button === undefined) continue;
      button.classList.toggle('iconbtn--active', activeMode === mode);
      button.title = activeMode === mode ? `Выключить: ${TITLE_BY_MODE[mode]}` : TITLE_BY_MODE[mode];
    }
  };

  const switchTo = (mode: ThereminMode): void => {
    if (activating) return;
    if (activeMode === mode) {
      restore();
      render();
      return;
    }
    activating = true;
    const activate = async (): Promise<void> => {
      await Promise.resolve(options.onStart?.());
      if (savedBindings === null) savedBindings = session.bindings();
      applyMode(mode);
      if (!(session.state().sources.get('camera') ?? false)) {
        await session.startSource('camera');
      }
      activeMode = mode;
      activating = false;
      render();
    };
    void activate().catch(() => {
      activating = false;
      render();
    });
  };

  for (const mode of ['cello', 'theremin'] as const) {
    const button = createIconButton({
      icon: ICON_BY_MODE[mode],
      title: TITLE_BY_MODE[mode],
      onClick: () => {
        switchTo(mode);
      },
    });
    buttons.set(mode, button);
    modes.append(button);
  }

  root.append(modes);

  return {
    element: root,
    destroy: () => {
      if (savedBindings !== null) session.setBindings(savedBindings);
      root.replaceChildren();
    },
  };
};
