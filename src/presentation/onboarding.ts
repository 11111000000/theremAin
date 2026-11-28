/**
 * Онбординг новичка (FR-13): «свист = высота, удар = ритм» за две минуты.
 *
 * Три коротких шага и одна кнопка. Показывается один раз (флаг —
 * application/onboarding), панель убирается, инструмент остаётся.
 */

export type OnboardingStep = {
  readonly title: string;
  readonly text: string;
};

export type OnboardingView = {
  readonly steps: readonly OnboardingStep[];
  readonly buttonText: string;
};

export const onboardingView = (): OnboardingView => ({
  steps: [
    { title: '1 · Свист — высота', text: 'Свисти — голос инструмента повторит твою высоту.' },
    { title: '2 · Нащёкивание — ритм', text: 'Нащёкивай у микрофона — удары лягут в луп.' },
    { title: '3 · Дальше — привязки', text: 'Камера, клавиатура, геймпад и MIDI связываются с любым параметром в редакторе ниже.' },
  ],
  buttonText: 'Понятно, играем',
});

export type OnboardingPanelOptions = {
  readonly onDone: () => void;
};

export type OnboardingPanel = {
  readonly element: HTMLElement;
  readonly destroy: () => void;
};

/** Создать панель онбординга. */
export const createOnboardingPanel = (options: OnboardingPanelOptions): OnboardingPanel => {
  const root = document.createElement('div');
  root.className = 'onboarding';

  const view = onboardingView();
  const steps = document.createElement('div');
  steps.className = 'onboarding__steps';
  for (const step of view.steps) {
    const item = document.createElement('div');
    item.className = 'onboarding__step';
    const title = document.createElement('div');
    title.className = 'onboarding__title';
    title.textContent = step.title;
    const text = document.createElement('div');
    text.className = 'onboarding__text';
    text.textContent = step.text;
    item.append(title, text);
    steps.append(item);
  }

  const button = document.createElement('button');
  button.className = 'hud__button';
  button.type = 'button';
  button.textContent = view.buttonText;
  button.addEventListener('click', options.onDone);

  root.append(steps, button);

  return {
    element: root,
    destroy: () => {
      root.replaceChildren();
    },
  };
};
