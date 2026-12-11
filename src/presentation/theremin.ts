/**
 * Панель «Терменвокс»: классическое управление двумя руками (FR-08+).
 *
 * Настоящий терменвокс — это ТРИ вещи, и все они здесь:
 *   - **антенна высоты**: правая рука влево-вправо — высота БЕЗ сетки,
 *     непрерывно, с портаменто (voice.glide);
 *   - **петля громкости**: левая рука ближе-дальше — громкость (ближе к
 *     «антенне» — тише, вплоть до полной тишины);
 *   - **непрерывный тон**: пока руки в кадре, голос звучит.
 *
 * Роли рук назначает НАБОР ПРИВЯЗОК, а не код: панель включает
 * терменвокс-набор поверх текущего и возвращает прежний при выключении.
 * Дефолт реестра — тот же терменвокс: «включил, нажал кнопку, машешь
 * руками» — без промежуточных экранов.
 */

import type { Binding } from '~/domain/binding/types';
import type { ParamId } from '~/domain/params/types';
import { defaultTransform } from '~/domain/binding/types';

/** Приоритет терменвокс-привязок: выше свиста (10) и ритма. */
export const THEREMIN_PRIORITY = 30;

/**
 * Привязки, которые терменвокс забирает себе: все, что крутит высоту,
 * громкость, вибрато и тембр. Свист и другие источники молчат по своим
 * причинам — конфликтов приоритетов не нужно.
 */
const VOICE_TARGETS: readonly string[] = ['voice.pitch', 'voice.level', 'voice.vibratoDepth', 'tone.cutoff'];

/** Терменвокс-набор: классические роли двух рук. */
export const thereminBindings = (): readonly Binding[] => {
  const binding = (channel: string, target: string, invert: boolean, priority: number): Binding => ({
    id: `theremin.${channel}->${target}`,
    source: 'camera',
    channel,
    target,
    // Инверсия высоты: в селфи-предпросмотре рука физически правее
    // выглядит правее, и игрок ждёт «правее = выше» — а X кадра при этом
    // уменьшается.
    transform: { ...defaultTransform, invert, deadzone: 0 },
    enabled: true,
    priority,
  });

  return [
    binding('right.x', 'voice.pitch', true, THEREMIN_PRIORITY),
    binding('right.height', 'voice.vibratoDepth', false, THEREMIN_PRIORITY - 10),
    binding('left.depth', 'voice.level', false, THEREMIN_PRIORITY),
    binding('left.openness', 'tone.cutoff', false, THEREMIN_PRIORITY - 15),
  ];
};

/** Подмешать терменвокс-набор к прежним привязкам. */
export const mergeThereminBindings = (prev: readonly Binding[]): readonly Binding[] => {
  const kept = prev.filter((binding) => !VOICE_TARGETS.includes(binding.target));
  return [...kept, ...thereminBindings()];
};

/** Представление панели. */
export type ThereminView = {
  readonly buttonText: string;
  readonly hints: readonly string[];
};

export const thereminView = (active: boolean): ThereminView => ({
  buttonText: active ? 'Выключить терменвокс' : 'Включить терменвокс',
  hints: [
    'Правая рука влево-вправо — высота (непрерывно, с глиссандо).',
    'Правая рука выше — глубже вибрато.',
    'Левая рука ближе к камере — громче; убрала левую — тишина.',
    'Левая ладонь раскрыта сильнее — ярче тембр.',
  ],
});

export type ThereminPanelOptions = {
  readonly session: {
    readonly bindings: () => readonly Binding[];
    readonly setBindings: (bindings: readonly Binding[]) => void;
    readonly state: () => { readonly sources: ReadonlyMap<string, boolean> };
    readonly startSource: (sourceId: string) => Promise<void>;
  };
  /** Порт: терменвоксу нужен длинный портаменто и живое вибрато. */
  readonly port: {
    readonly applyParam: (id: ParamId, value: number) => void;
  };
  /**
   * Разбудить звук ДО включения режима.
   *
   * Звуковой движок создаётся лениво (autoplay policy), и кнопка
   * терменвокса — такой же жест пользователя, как кнопка микрофона. Без
   * пробуждения камера ловит руку, сцена рисует скелет, а порт молчит:
   * движка ещё нет, привязки уходят в пустоту — «рука ловится, звука нет».
   */
  readonly onStart?: () => void | Promise<void>;
};

export type ThereminPanel = {
  readonly element: HTMLElement;
  readonly destroy: () => void;
};

/** Портаменто терменвокса, с: дольше — «тянется», меньше — отрывисто. */
const THEREMIN_GLIDE_S = 0.08;

/** Частота вибрато терменвокса, Гц: 5…6 Гц — классика. */
const THEREMIN_VIBRATO_HZ = 5.5;

/** Значения по умолчанию, которые терменвокс меняет и возвращает. */
const DEFAULT_GLIDE_S = 0.015;
const DEFAULT_VIBRATO_HZ = 5;

const el = (tag: string, className?: string): HTMLElement => {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  return node;
};

/** Создать панель над сессией. */
export const createThereminPanel = (options: ThereminPanelOptions): ThereminPanel => {
  const { session, port } = options;

  const root = el('div', 'theremin');
  const button = document.createElement('button');
  button.className = 'hud__button';
  button.type = 'button';
  const hints = el('div', 'theremin__hints');

  const view = thereminView(false);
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
      button.textContent = thereminView(false).buttonText;
      return;
    }
    if (activating) return;
    activating = true;

    const activate = async (): Promise<void> => {
      // Звук — первым: иначе высота и громкость придут в несуществующий
      // движок, и «рука ловится, а звука нет».
      await Promise.resolve(options.onStart?.());
      savedBindings = session.bindings();
      session.setBindings(mergeThereminBindings(savedBindings));
      port.applyParam('voice.glide', THEREMIN_GLIDE_S);
      port.applyParam('voice.vibratoRate', THEREMIN_VIBRATO_HZ);
      // Камера — источник терменвокса: если ещё не включена, включить.
      if (!(session.state().sources.get('camera') ?? false)) {
        await session.startSource('camera');
      }
      activating = false;
      button.textContent = thereminView(true).buttonText;
    };

    void activate().catch(() => {
      activating = false;
      button.textContent = thereminView(false).buttonText;
    });
  });

  root.append(button, hints);

  return {
    element: root,
    destroy: () => {
      // Выключение панели при активном режиме возвращает привязки:
      // панель не должна оставлять инструмент «в терменвоксе» молча.
      if (savedBindings !== null) session.setBindings(savedBindings);
      root.replaceChildren();
    },
  };
};
