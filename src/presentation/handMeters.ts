/**
 * Живые метры рук: что система ВИДИТ от твоих движений.
 *
 * Две полосы: высота ЛЕВОЙ руки (это будущая нота) и скорость ПРАВОЙ
 * руки (это смычок и громкость). Человек двигает руки и сразу видит,
 * доходит ли движение до инструмента: полоса ползёт — система слышит,
 * полоса стоит — движение не поймано. Числа в процентах — чтобы говорить
 * об одном и том же («у меня высота 80, а нота низкая»).
 *
 * Как у остальных панелей: чистая функция-вьюмодель (тестируется без DOM)
 * и DOM-компонент.
 */

/** Представление метров: ОДНА правая рука — две полосы. */
export type HandMetersView = {
  /** Вертикаль правой руки (высота = нота), 0…100. */
  readonly pitchPct: number;
  /** Скорость смычка (движение = громкость), 0…100. */
  readonly bowPct: number;
  /** Подпись полосы высоты. */
  readonly pitchLabel: string;
  /** Подпись полосы смычка. */
  readonly bowLabel: string;
};

/** Сжать 0…1 в 0…100 с защитой от мусора. */
const toPct = (value: number | undefined): number => {
  if (value === undefined || !Number.isFinite(value)) return 0;
  return Math.round(Math.min(Math.max(value, 0), 1) * 100);
};

export const handMetersView = (channels: ReadonlyMap<string, number>): HandMetersView => ({
  pitchPct: toPct(channels.get('right.height')),
  bowPct: toPct(channels.get('right.bowSpeed')),
  pitchLabel: 'Правая: вверх-вниз — высота ноты',
  bowLabel: 'Правая: влево-вправо — смычок (звук)',
});

export type HandMetersOptions = {
  readonly session: {
    readonly state: () => { readonly channels: ReadonlyMap<string, number> };
    readonly subscribe: (listener: () => void) => () => void;
  };
};

export type HandMeters = {
  readonly element: HTMLElement;
  readonly destroy: () => void;
};

/** Создать метры рук. */
export const createHandMeters = (options: HandMetersOptions): HandMeters => {
  const root = document.createElement('div');
  root.className = 'meters';

  const leftRow = document.createElement('div');
  leftRow.className = 'meters__row';
  const leftLabel = document.createElement('span');
  leftLabel.className = 'meters__label';
  const leftBar = document.createElement('div');
  leftBar.className = 'meters__bar';
  const leftFill = document.createElement('div');
  leftFill.className = 'meters__fill meters__fill--pitch';
  leftBar.append(leftFill);
  leftRow.append(leftLabel, leftBar);

  const rightRow = document.createElement('div');
  rightRow.className = 'meters__row';
  const rightLabel = document.createElement('span');
  rightLabel.className = 'meters__label';
  const rightBar = document.createElement('div');
  rightBar.className = 'meters__bar';
  const rightFill = document.createElement('div');
  rightFill.className = 'meters__fill meters__fill--bow';
  rightBar.append(rightFill);
  rightRow.append(rightLabel, rightBar);

  root.append(leftRow, rightRow);

  const render = (): void => {
    const view = handMetersView(options.session.state().channels);
    leftLabel.textContent = `${view.pitchLabel}: ${view.pitchPct}%`;
    rightLabel.textContent = `${view.bowLabel}: ${view.bowPct}%`;
    leftFill.style.width = `${view.pitchPct}%`;
    rightFill.style.width = `${view.bowPct}%`;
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
