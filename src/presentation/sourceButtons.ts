/**
 * Кнопки источников «по кнопке» (камера, MIDI).
 *
 * Источники с `autoStart: false` сессией не запускаются: им нужен явный
 * жест с объяснением, что будет видно/услышано. Кнопки собираются из
 * реестра — новый «ручной» источник появляется сам, без правки main.
 *
 * Перед запуском вызывается `onStart`: звуковой движок создаётся лениво
 * (autoplay policy), и источник без звука — «камера работает, а тихо».
 */

import type { Registry } from '~/application/registry';
import type { Session } from '~/application/session';
import { createIconButton } from '~/presentation/icons';
import type { IconName } from '~/presentation/icons';

/** Иконка источника по его id: неизвестный — «играем». */
const ICON_BY_SOURCE: Record<string, IconName> = {
  camera: 'camera',
  midi: 'midi',
};

/** Подпись кнопки источника. */
export const sourceButtonLabel = (title: string, started: boolean): string =>
  started ? `Выключить: ${title}` : `Включить: ${title}`;

export type SourceButtonsOptions = {
  readonly session: Session;
  readonly registry: Registry;
  /** Разбудить звук ДО запуска источника: движение в несуществующий движок молчит. */
  readonly onStart?: () => void;
};

export type SourceButtons = {
  readonly element: HTMLElement;
  readonly destroy: () => void;
};

const BUTTON_CLASS = 'hud__button';

/** Создать блок кнопок ручных источников. */
export const createSourceButtons = (options: SourceButtonsOptions): SourceButtons => {
  const { session, registry } = options;
  const root = document.createElement('div');
  root.className = 'sources';

  const manual = registry.adapters.filter((adapter) => adapter.autoStart === false);
  const buttons = new Map<string, HTMLButtonElement>();

  for (const adapter of manual) {
    const button = createIconButton({
      icon: ICON_BY_SOURCE[adapter.id] ?? 'play',
      title: sourceButtonLabel(adapter.title, false),
      onClick: () => {
        const started = session.state().sources.get(adapter.id) ?? false;
        if (started) {
          session.stopSource(adapter.id);
          return;
        }
        options.onStart?.();
        void session.startSource(adapter.id);
      },
    });
    button.classList.add(BUTTON_CLASS);
    buttons.set(adapter.id, button);
    root.append(button);
  }

  const render = (state: { readonly sources: ReadonlyMap<string, boolean> }): void => {
    for (const adapter of manual) {
      const button = buttons.get(adapter.id);
      if (button === undefined) continue;
      button.title = sourceButtonLabel(adapter.title, state.sources.get(adapter.id) ?? false);
      button.setAttribute('aria-label', button.title);
    }
  };

  const unsubscribe = session.subscribe(render);
  render(session.state());

  return {
    element: root,
    destroy: () => {
      unsubscribe();
      root.replaceChildren();
    },
  };
};
