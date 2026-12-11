/**
 * Первая подсказка — одна строка (FR-13, но по-спокойному).
 *
 * Никакого мастера: «дзен»-приложение не объясняет себя списком шагов, а
 * показывает одну строку и замолкает, как только инструмент доказал, что
 * работает (человек засвистел или постучал). Проверять «понял ли человек»
 * нечем и незачем: если он услышал звук в ответ на своё действие — он
 * понял.
 *
 * Текст живёт в presentation, флаг «показывали» — в application (localStorage
 * в presentation запрещён архитектурой).
 */

import type { Session, SessionState } from '~/application/session';
import { loadOnboarded, saveOnboarded } from '~/application/onboarding';

/** Текст первой подсказки. */
export const FIRST_HINT_TEXT = 'Включи терменвокс и маши руками: правая — высота, левая — громкость.';

/**
 * Видна ли подсказка.
 *
 * Видна, пока это первый запуск И человек ещё ничего не сыграл: как
 * только прозвучала нота или удар — строка исчезает, потому что дальше она
 * уже не подсказывает, а шумит.
 */
export const firstHintView = (
  state: SessionState,
  firstRun: boolean,
): { readonly visible: boolean; readonly text: string } => {
  const producedSound = state.note !== null || state.rhythm.pattern.hits.length > 0;
  return {
    visible: firstRun && !producedSound,
    text: FIRST_HINT_TEXT,
  };
};

export type FirstHintOptions = {
  readonly session: Session;
};

export type FirstHintPanel = {
  readonly element: HTMLElement;
  readonly destroy: () => void;
};

/** Создать первую подсказку: строка, которая исчезает сама. */
export const createFirstHint = (options: FirstHintOptions): FirstHintPanel => {
  const { session } = options;

  const root = document.createElement('div');
  root.className = 'hint';
  const text = document.createElement('div');
  text.className = 'hint__text';
  root.append(text);

  const render = (state: SessionState): void => {
    const firstRun = !loadOnboarded();
    const view = firstHintView(state, firstRun);
    text.textContent = view.text;
    root.hidden = !view.visible;
    // Человек заиграл — подсказка своё дело сделала, больше не показываем.
    if (!view.visible && firstRun) saveOnboarded();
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
