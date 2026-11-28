/**
 * Шумомер: фон комнаты против сигнала — подсказка калибровки (M7).
 *
 * Чистая функция: оси микрофона → что написать человеку. Порог «шумно»
 * подобран по ощущению, а не по математике: фон выше половины шкалы —
 * значит, детектор ударов ловит и комнату тоже.
 */

/** Фон выше этой доли шкалы — «в комнате шумно». */
export const NOISY_THRESHOLD = 0.5;

export type NoiseMeterView = {
  /** «Фон −54 дБ» или «фон ещё не измерен». */
  readonly noiseText: string;
  /** Подсказка калибровки: пусто, если жаловаться не на что. */
  readonly hintText: string;
};

export const noiseMeterView = (channels: ReadonlyMap<string, number>): NoiseMeterView => {
  const noise = channels.get('mic.noise');
  const level = channels.get('mic.level');

  if (noise === undefined || (noise === 0 && level !== undefined && level === 0)) {
    return { noiseText: 'фон ещё не измерен', hintText: '' };
  }

  // Шкала 0…1 — это −60…0 дБ: показываем человеку то, что он понимает.
  const db = Math.round(-60 + noise * 60);
  const noiseText = `фон: −${Math.max(Math.abs(db), 1)} дБ`;
  if (noise >= NOISY_THRESHOLD) {
    return {
      noiseText,
      hintText: 'в комнате шумно: удар срабатывает на шум — подойди к микрофону или выключи вентилятор',
    };
  }
  return { noiseText, hintText: '' };
};

export type NoiseMeterOptions = {
  /** Источник состояния: сессия или совместимый снимок. */
  readonly session: {
    readonly state: () => { readonly channels: ReadonlyMap<string, number> };
    readonly subscribe: (listener: () => void) => () => void;
  };
};

export type NoiseMeter = {
  readonly element: HTMLElement;
  readonly destroy: () => void;
};

/** Создать строку шумомера под индикатором. */
export const createNoiseMeter = (options: NoiseMeterOptions): NoiseMeter => {
  const root = document.createElement('div');
  root.className = 'noise';
  const noise = document.createElement('div');
  noise.className = 'noise__value';
  const hint = document.createElement('div');
  hint.className = 'noise__hint';
  root.append(noise, hint);

  const render = (): void => {
    const view = noiseMeterView(options.session.state().channels);
    noise.textContent = view.noiseText;
    hint.textContent = view.hintText;
  };

  const unsubscribe = options.session.subscribe(render);
  render();

  return {
    element: root,
    destroy: () => {
      unsubscribe();
      root.replaceChildren();
    },
  };
};
