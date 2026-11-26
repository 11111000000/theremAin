/**
 * Панель «Повторяй»: фаза, эталон, отчёт.
 *
 * Как у остальных компонентов: `parrotView` — чистая функция (тестируется
 * без DOM), `createParrotPanel` — DOM. Логика режима живёт в
 * application/parrotMode; панель только показывает фазу и зовёт `start()`.
 */

import type { ParrotMode, ParrotState } from '~/application/parrotMode';

/** Представление панели. */
export type ParrotView = {
  /** Что происходит: «Слушай», «Повтори!», «Отчёт», приглашение. */
  readonly phaseText: string;
  /** Доли фразы: есть удар в доле или нет. */
  readonly beats: readonly boolean[];
  /** Текст отчёта; до конца попытки — пустая строка. */
  readonly reportText: string;
  /** Попытка сдана: для подсветки отчёта. */
  readonly passed: boolean;
  /** Подпись кнопки. */
  readonly buttonText: string;
};

const PHASE_TEXT: Record<ParrotState['phase'], string> = {
  idle: 'Нажми «Новая фраза» — я сыграю, ты повтори.',
  demo: 'Слушай…',
  listen: 'Повтори!',
  done: 'Отчёт',
};

export const parrotView = (state: ParrotState): ParrotView => {
  const beats: boolean[] = [];
  const beatsTotal = state.phrase?.beats ?? 8;
  for (let beat = 0; beat < beatsTotal; beat += 1) {
    beats.push((state.phrase?.steps ?? []).includes(beat * 4));
  }

  const report = state.report;
  const reportText = report === null
    ? ''
    : `доли ${report.matchedBeats}/${report.expectedBeats} · точность ${Math.round(report.meanAbsDeltaMs)} мс${report.passed ? ' — сдано' : ' — не сдано'}`;

  return {
    phaseText: PHASE_TEXT[state.phase],
    beats,
    reportText,
    passed: report?.passed ?? false,
    buttonText: state.phase === 'listen' ? 'Идёт попытка…' : 'Новая фраза',
  };
};

export type ParrotPanelOptions = {
  readonly parrot: ParrotMode;
};

export type ParrotPanel = {
  readonly element: HTMLElement;
  readonly destroy: () => void;
};

const el = (tag: string, className?: string): HTMLElement => {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  return node;
};

/** Создать панель над режимом. */
export const createParrotPanel = (options: ParrotPanelOptions): ParrotPanel => {
  const { parrot } = options;

  const root = el('div', 'parrot');
  const phase = el('div', 'parrot__phase');
  const beats = el('div', 'parrot__beats');
  const report = el('div', 'parrot__report');
  const button = document.createElement('button');
  button.className = 'parrot__button';
  button.type = 'button';
  button.addEventListener('click', () => {
    parrot.start();
  });

  root.append(phase, beats, report, button);

  const render = (state: ParrotState): void => {
    const view = parrotView(state);
    phase.textContent = view.phaseText;
    report.textContent = view.reportText;
    report.classList.toggle('parrot__report--passed', view.passed);
    button.textContent = view.buttonText;
    button.disabled = state.phase === 'listen';

    const dots = view.beats.map((hit) => {
      const dot = el('span', hit ? 'parrot__beat parrot__beat--hit' : 'parrot__beat');
      return dot;
    });
    beats.replaceChildren(...dots);
  };

  const unsubscribe = parrot.subscribe(render);
  render(parrot.state());

  return {
    element: root,
    destroy: () => {
      unsubscribe();
      root.replaceChildren();
    },
  };
};
