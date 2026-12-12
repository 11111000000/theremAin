/**
 * Панель «Виолончель»: смычковое управление двумя руками.
 *
 * Левая рука вверх/вниз ведёт высоту, мелкая дрожь превращается в вибрато.
 * Правая рука работает смычком: движение открывает звук, а скорость
 * делает тембр ярче и «дышащим». Панель активирует набор привязок
 * виолончели и возвращает прежний набор при выключении.
 */

import type { Binding } from '~/domain/binding/types';
import type { ParamId } from '~/domain/params/types';

/** Приоритет привязок виолончели: выше старых инструментальных профилей. */
export const CELLO_PRIORITY = 30;

/** Параметры голоса, которые забирает виолончель. */
const VOICE_TARGETS: readonly string[] = [
  'voice.pitch',
  'voice.level',
  'voice.vibratoDepth',
  'voice.vibratoRate',
  'voice.noise',
  'tone.cutoff',
];

/** Набор виолончели: роли двух рук. */
export const celloBindings = (): readonly Binding[] => {
  const binding = (channel: string, target: string, transform: Binding['transform'], priority: number): Binding => ({
    id: `cello.${channel}->${target}`,
    source: 'camera',
    channel,
    target,
    transform,
    enabled: true,
    priority,
  });

  return [
    binding('left.height', 'voice.pitch', { invert: false, curve: 'linear', deadzone: 0, gain: 1, clamp: true }, CELLO_PRIORITY),
    binding('right.bowSpeed', 'voice.level', { invert: false, curve: 'linear', deadzone: 0.02, gain: 1, clamp: true }, CELLO_PRIORITY),
    binding('right.bowSpeed', 'tone.cutoff', { invert: false, curve: 'linear', deadzone: 0.02, gain: 0.55, clamp: true }, CELLO_PRIORITY - 25),
    binding('right.bowSpeed', 'voice.noise', { invert: false, curve: 'linear', deadzone: 0.02, gain: 0.4, clamp: true }, CELLO_PRIORITY - 25),
    binding('left.vibratoDepth', 'voice.vibratoDepth', { invert: false, curve: 'linear', deadzone: 0, gain: 1, clamp: true }, CELLO_PRIORITY),
    binding('left.vibratoRate', 'voice.vibratoRate', { invert: false, curve: 'linear', deadzone: 0, gain: 1, clamp: true }, CELLO_PRIORITY),
  ];
};

/** Подмешать набор виолончели к прежним привязкам. */
export const mergeCelloBindings = (prev: readonly Binding[]): readonly Binding[] => {
  const kept = prev.filter((binding) => !VOICE_TARGETS.includes(binding.target));
  return [...kept, ...celloBindings()];
};

/** Представление панели. */
export type CelloView = {
  readonly buttonText: string;
  readonly hints: readonly string[];
};

export const celloView = (active: boolean): CelloView => ({
  buttonText: active ? 'Выключить виолончель' : 'Включить виолончель',
  hints: [
    'Левая рука вверх-вниз — высота.',
    'Мелкая дрожь левой руки — вибрато.',
    'Правая рука движется — смычок и звук.',
    'Быстрее смычок — громче и ярче тембр.',
  ],
});

export type CelloPanelOptions = {
  readonly session: {
    readonly bindings: () => readonly Binding[];
    readonly setBindings: (bindings: readonly Binding[]) => void;
    readonly state: () => { readonly sources: ReadonlyMap<string, boolean> };
    readonly startSource: (sourceId: string) => Promise<void>;
  };
  /** Порт: виолончели нужны длинный портаменто и живое вибрато. */
  readonly port: {
    readonly applyParam: (id: ParamId, value: number) => void;
  };
  /**
   * Разбудить звук ДО включения режима.
   *
   * Звуковой движок создаётся лениво (autoplay policy), и кнопка
   * виолончели — такой же жест пользователя, как кнопка микрофона. Без
   * пробуждения камера ловит руку, сцена рисует скелет, а порт молчит:
   * движка ещё нет, привязки уходят в пустоту — «рука ловится, звука нет».
   */
  readonly onStart?: () => void | Promise<void>;
};

export type CelloPanel = {
  readonly element: HTMLElement;
  readonly destroy: () => void;
};

/** Портаменто виолончели, с: дольше — «тянется», меньше — отрывисто. */
const CELLO_GLIDE_S = 0.08;

/** Частота вибрато виолончели, Гц: 5…6 Гц — классика. */
const CELLO_VIBRATO_HZ = 5.5;

/** Значения по умолчанию, которые виолончель меняет и возвращает. */
const DEFAULT_GLIDE_S = 0.015;
const DEFAULT_VIBRATO_HZ = 5;

const el = (tag: string, className?: string): HTMLElement => {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  return node;
};

/** Создать панель над сессией. */
export const createCelloPanel = (options: CelloPanelOptions): CelloPanel => {
  const { session, port } = options;

  const root = el('div', 'theremin');
  const button = document.createElement('button');
  button.className = 'hud__button';
  button.type = 'button';
  const hints = el('div', 'theremin__hints');

  const view = celloView(false);
  button.textContent = view.buttonText;
  hints.replaceChildren(
    ...view.hints.map((hint) => {
      const line = el('div', 'theremin__hint');
      line.textContent = hint;
      return line;
    }),
  );

  let savedBindings: readonly Binding[] | null = null;
  /** Активация идёт: второй клик до её конца не должен дублировать старт. */
  let activating = false;

  button.addEventListener('click', () => {
    if (savedBindings !== null) {
      session.setBindings(savedBindings);
      savedBindings = null;
      port.applyParam('voice.glide', DEFAULT_GLIDE_S);
      port.applyParam('voice.vibratoRate', DEFAULT_VIBRATO_HZ);
      button.textContent = celloView(false).buttonText;
      return;
    }
    if (activating) return;
    activating = true;

    const activate = async (): Promise<void> => {
      // Звук — первым: иначе высота и громкость придут в несуществующий
      // движок, и «рука ловится, а звука нет».
      await Promise.resolve(options.onStart?.());
      savedBindings = session.bindings();
      port.applyParam('voice.glide', CELLO_GLIDE_S);
      port.applyParam('voice.vibratoRate', CELLO_VIBRATO_HZ);
      session.setBindings(mergeCelloBindings(savedBindings));
      // Камера — источник виолончели: если ещё не включена, включить.
      if (!(session.state().sources.get('camera') ?? false)) {
        await session.startSource('camera');
      }
      activating = false;
      button.textContent = celloView(true).buttonText;
    };

    void activate().catch(() => {
      activating = false;
      button.textContent = celloView(false).buttonText;
    });
  });

  root.append(button, hints);

  return {
    element: root,
    destroy: () => {
      // Выключение панели при активном режиме возвращает привязки:
      // панель не должна оставлять инструмент в другом режиме молча.
      if (savedBindings !== null) session.setBindings(savedBindings);
      root.replaceChildren();
    },
  };
};
