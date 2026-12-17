/**
 * Панель «Смычок»: управление двумя руками, как у виолончели.
 *
 * Правая рука — СИЛА ИГРЫ: сжал кулак = прижал смычок (громко, ярко),
 * раскрыл ладонь = снял смычок (тишина), слабое сжатие — тихо и мягко
 * (экспоненциальная кривая силы). Движение правой руки добавляет
 * громкости сверху; дрожь любой руки — тонкое вибрато.
 * Левая рука вверх-вниз — ВЫСОТА: дискретно по ступеням лада (гистерезис
 * гасит мигание у границы) или свободно — решает переключатель лада,
 * панель его не трогает.
 *
 * Режим — НАБОР ПРИВЯЗОК, а не код: панель сохраняет прежний набор и
 * возвращает его при выключении.
 */

import type { Binding } from '~/domain/binding/types';
import type { ParamId } from '~/domain/params/types';
import { createIconButton } from '~/presentation/icons';

/** Приоритет привязок смычка: выше старых инструментальных профилей. */
export const CELLO_PRIORITY = 30;

/** Параметры голоса, которые забирает смычок. */
const VOICE_TARGETS: readonly string[] = [
  'voice.pitch',
  'voice.level',
  'voice.vibratoDepth',
  'voice.vibratoRate',
  'voice.noise',
  'tone.cutoff',
];

/**
 * Окно высоты термена, MIDI: D3…A4 (19 полутонов) — как в реестре
 * (наборы должны совпадать, иначе панель и профиль играют по-разному).
 */
export const CELLO_PITCH_SPAN = { min: 52, max: 69 } as const;

/**
 * Набор термена:
 *  - ПРАВАЯ рука — сила игры: сжатие (right.openness) — основа громкости
 *    и яркости (кривая силы: слабое сжатие — тихо и мягко), скорость
 *    (right.bowSpeed) добавляется к громкости; наборы должны совпадать
 *    с реестром;
 *  - ЛЕВАЯ рука вверх-вниз (left.height) — высота;
 *  - дрожь обеих рук — тонкое вибрато, частоту ведёт левая.
 */
export const celloBindings = (): readonly Binding[] => [
  makeBinding('cello', 'left.height', 'voice.pitch', { invert: true, curve: 'linear', deadzone: 0, gain: 1, clamp: true, span: { ...CELLO_PITCH_SPAN } }, CELLO_PRIORITY),
  makeBinding('cello', 'right.openness', 'voice.level', { invert: true, curve: 'exp', deadzone: 0.02, gain: 1, clamp: true }, CELLO_PRIORITY),
  makeBinding('cello', 'right.bowSpeed', 'voice.level', { invert: false, curve: 'linear', deadzone: 0.02, gain: 0.6, clamp: true }, CELLO_PRIORITY),
  makeBinding('cello', 'right.openness', 'tone.cutoff', { invert: true, curve: 'exp', deadzone: 0.02, gain: 0.55, clamp: true }, CELLO_PRIORITY - 25),
  makeBinding('cello', 'left.vibratoDepth', 'voice.vibratoDepth', { invert: false, curve: 'linear', deadzone: 0, gain: 0.7, clamp: true }, CELLO_PRIORITY),
  makeBinding('cello', 'right.vibratoDepth', 'voice.vibratoDepth', { invert: false, curve: 'linear', deadzone: 0, gain: 0.4, clamp: true }, CELLO_PRIORITY),
  makeBinding('cello', 'left.vibratoRate', 'voice.vibratoRate', { invert: false, curve: 'linear', deadzone: 0, gain: 1, clamp: true }, CELLO_PRIORITY),
  makeBinding('cello', 'right.vibratoRate', 'voice.vibratoRate', { invert: false, curve: 'linear', deadzone: 0, gain: 1, clamp: true }, CELLO_PRIORITY - 25),
];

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

/** Подмешать набор смычка к прежним привязкам. */
export const mergeCelloBindings = (prev: readonly Binding[]): readonly Binding[] => {
  const kept = prev.filter((binding) => !VOICE_TARGETS.includes(binding.target));
  return [...kept, ...celloBindings()];
};

/** Подсказка режима: одна рука делает всё. */
export const celloHints = (): readonly string[] => [
  'Правая рука: сжал кулак — громче, раскрыл ладонь — тише.',
  'Движение правой руки подливает громкость.',
  'Левая рука вверх-вниз — высота.',
  'Дрожь любой руки — тонкое вибрато. Лад над сценой: дискретно или свободно.',
];

/** Портаменто смычка, с: ноты перетекают, а не перескакивают. */
export const CELLO_GLIDE_S = 0.08;

/** Частота вибрато, Гц: 5…6 Гц — классика. */
const CELLO_VIBRATO_HZ = 5.5;

/** Значения по умолчанию, которые режим меняет и возвращает. */
const DEFAULT_GLIDE_S = 0.015;
const DEFAULT_VIBRATO_HZ = 5;

export type CelloPanelOptions = {
  readonly session: {
    readonly bindings: () => readonly Binding[];
    readonly setBindings: (bindings: readonly Binding[]) => void;
    readonly state: () => { readonly sources: ReadonlyMap<string, boolean> };
    readonly startSource: (sourceId: string) => Promise<void>;
  };
  /** Порт: смычку нужны портаменто и живое вибрато. */
  readonly port: {
    readonly applyParam: (id: ParamId, value: number) => void;
  };
  /**
   * Разбудить звук ДО включения режима: движок создаётся лениво
   * (autoplay policy), и кнопка смычка — жест пользователя.
   */
  readonly onStart?: () => void | Promise<void>;
};

export type CelloPanel = {
  readonly element: HTMLElement;
  readonly destroy: () => void;
};

const el = (tag: string, className?: string): HTMLElement => {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  return node;
};

/** Кнопка смычка: одна иконка, вся суть — в подсказке. */
export const createCelloPanel = (options: CelloPanelOptions): CelloPanel => {
  const { session, port } = options;

  const root = el('div', 'theremin');
  const button = createIconButton({
    icon: 'cello',
    title: 'Термен: правой сжимай кулак — громкость, левой вверх-вниз — высота',
    onClick: () => {
      if (active) {
        restore();
        render();
        return;
      }
      if (activating) return;
      activating = true;
      const activate = async (): Promise<void> => {
        await Promise.resolve(options.onStart?.());
        if (savedBindings === null) savedBindings = session.bindings();
        port.applyParam('voice.glide', CELLO_GLIDE_S);
        port.applyParam('voice.vibratoRate', CELLO_VIBRATO_HZ);
        // Мгновенный стоп требует сухого звука: хвост реверба и задержки
        // звучал как «эхо после остановки руки». Резко сушим.
        port.applyParam('space.reverb', 0.05);
        port.applyParam('space.delayFeedback', 0.05);
        port.applyParam('space.delayTime', 0.15);
        session.setBindings(mergeCelloBindings(savedBindings));
        if (!(session.state().sources.get('camera') ?? false)) {
          await session.startSource('camera');
        }
        active = true;
        activating = false;
        render();
      };
      void activate().catch(() => {
        activating = false;
        render();
      });
    },
  });

  let active = false;
  let savedBindings: readonly Binding[] | null = null;
  /** Активация идёт: клики до её конца не должны дублировать старт. */
  let activating = false;

  const restore = (): void => {
    if (savedBindings !== null) session.setBindings(savedBindings);
    savedBindings = null;
    port.applyParam('voice.glide', DEFAULT_GLIDE_S);
    port.applyParam('voice.vibratoRate', DEFAULT_VIBRATO_HZ);
    active = false;
  };

  const render = (): void => {
    button.classList.toggle('iconbtn--active', active);
    button.title = active
      ? 'Выключить смычок'
      : 'Кулак: правой сжатие — громкость, левой вверх-вниз — высота';
    button.setAttribute('aria-label', button.title);
  };

  root.append(button);

  return {
    element: root,
    destroy: () => {
      if (savedBindings !== null) session.setBindings(savedBindings);
      root.replaceChildren();
    },
  };
};
