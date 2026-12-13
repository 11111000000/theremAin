/**
 * Кнопка эха: реверб и задержка одним тапом.
 *
 * По умолчанию ВЫКЛ: игрок просил чистый сухой голос и мгновенный стоп —
 * хвост реверба и задержки звучал «послезвучием». Хочет пространство —
 * включает осознанно и слышит, что стоп станет мягче.
 */

const ECHO_ON: Readonly<Record<string, number>> = {
  'space.reverb': 0.3,
  'space.delayFeedback': 0.3,
  'space.delayTime': 0.4,
};

const ECHO_OFF: Readonly<Record<string, number>> = {
  'space.reverb': 0.03,
  'space.delayFeedback': 0.03,
  'space.delayTime': 0.15,
};

export const echoLabel = (on: boolean): string => (on ? 'Эхо: включено' : 'Эхо: выключено');

export const echoValues = (on: boolean): Readonly<Record<string, number>> =>
  on ? ECHO_ON : ECHO_OFF;

export type EchoToggleOptions = {
  readonly onApply: (on: boolean) => void;
  readonly initial?: boolean;
};

export type EchoToggle = {
  readonly element: HTMLElement;
  readonly destroy: () => void;
};

/** Создать кнопку эха. */
export const createEchoToggle = (options: EchoToggleOptions): EchoToggle => {
  let on = options.initial ?? false;

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'chip';
  const render = (): void => {
    button.textContent = echoLabel(on);
    button.classList.toggle('chip--on', on);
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
