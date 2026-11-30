import type { Session, SessionState } from '~/application/session';
import { RHYTHM_STYLES } from '~/domain/pattern/style';
import type { RhythmStyleId } from '~/domain/pattern/style';
import { hitSteps, stepsInLoop } from '~/domain/pattern/loop';

/**
 * Панель ритма: ЧТО приложение услышало и в каком стиле играет.
 *
 * Это не «игра» и не счёт очков: человек стучит, приложение называет
 * темп, показывает манеру (ровно / шафу / тройное деление) и играет с ним в
 * выбранном стиле. Переключатель стилей — главный элемент панели: он
 * меняет свинг, деление доли и множитель темпа сетки.
 *
 * Как и остальные панели: `rhythmPanelView` — чистая функция (тестируется
 * без DOM), `createRhythmPanel` — DOM.
 */

/** Стиль в переключателе. */
export type StyleOptionView = {
  readonly id: RhythmStyleId;
  readonly label: string;
  readonly note: string;
  readonly active: boolean;
};

/** Шаг лупа в панели. */
export type RhythmStepView = {
  readonly filled: boolean;
  readonly strength: number;
  readonly isBeat: boolean;
};

/** Представление панели ритма. */
export type RhythmPanelView = {
  /** Темп: «118 BPM» или «темп не определён». */
  readonly bpmText: string;
  /** Уверенность в темпе: по-русски, одной строкой. */
  readonly confidenceText: string;
  /** Догадка о манере: «похоже на шафу» и почему. */
  readonly guessText: string;
  /** Стили для переключателя. */
  readonly styles: readonly StyleOptionView[];
  /** Шаги лупа. */
  readonly steps: readonly RhythmStepView[];
  /** Последний удар: «точно 12 мс». */
  readonly hitText: string;
  /** Отчёт: «в ритме 4/5 · ошибка 18 мс». */
  readonly reportText: string;
};

const VERDICT_TEXT: Record<string, string> = {
  tight: 'точно',
  early: 'раньше',
  late: 'позже',
  off: 'мимо',
};

/** Порог, ниже которого темп считается «ещё не уверен». */
const CONFIDENT_TEMPO = 0.6;

export const rhythmPanelView = (state: SessionState): RhythmPanelView => {
  const { rhythm } = state;
  const bpmText = rhythm.detectedBpm === null
    ? 'темп не определён'
    : `${Math.round(rhythm.detectedBpm)} BPM`;
  const confidenceText = rhythm.detectedBpm === null
    ? 'стучи — посчитаю'
    : rhythm.tempoConfidence >= CONFIDENT_TEMPO
      ? 'уверенно'
      : 'темп качается';

  const guess = rhythm.styleGuess;
  const guessText = guess === null
    ? 'манеру определю по первым ударам'
    : `похоже на «${styleLabel(guess.style)}» — ${guess.reason}`;

  const styles: StyleOptionView[] = RHYTHM_STYLES.map((style) => ({
    id: style.id,
    label: style.label,
    note: style.note,
    active: style.id === rhythm.style,
  }));

  const steps: RhythmStepView[] = [];
  const total = stepsInLoop(rhythm.pattern);
  // Удар стоит в цикле по ВРЕМЕНИ: его место на сетке выводится, но клетки
  // заполняются по позиции внутри цикла, а не по абсолютному шагу.
  const byStep = new Map(hitSteps(rhythm.pattern).map((hit) => [hit.step, hit.strength]));
  for (let step = 0; step < total; step += 1) {
    const strength = byStep.get(step);
    steps.push({
      filled: strength !== undefined,
      strength: strength ?? 0,
      isBeat: step % 4 === 0,
    });
  }

  return {
    bpmText,
    confidenceText,
    guessText,
    styles,
    steps,
    hitText: hitTextOf(rhythm.lastHit),
    reportText: reportTextOf(rhythm.report),
  };
};

/** Подпись стиля по идентификатору. */
const styleLabel = (id: RhythmStyleId): string =>
  RHYTHM_STYLES.find((style) => style.id === id)?.label ?? id;

/** Вердикт удара: слово + величина смещения. */
const hitTextOf = (hit: SessionState['rhythm']['lastHit']): string => {
  if (hit === null) return '';
  const word = VERDICT_TEXT[hit.verdict] ?? 'мимо';
  return `${word} ${Math.round(Math.abs(hit.deltaMs))} мс`;
};

/** Отчёт по серии: попадания и средняя ошибка. */
const reportTextOf = (report: SessionState['rhythm']['report']): string => {
  if (report.total === 0) return 'ударов пока нет';
  return `в ритме ${report.hits}/${report.total} · ошибка ${Math.round(report.meanAbsDeltaMs)} мс`;
};

export type RhythmPanelOptions = {
  readonly session: Session;
};

export type RhythmPanel = {
  readonly element: HTMLElement;
  readonly destroy: () => void;
};

/** Создать панель ритма над сессией. */
export const createRhythmPanel = (options: RhythmPanelOptions): RhythmPanel => {
  const { session } = options;

  const root = document.createElement('section');
  root.className = 'card rhythmPanel';

  const head = document.createElement('div');
  head.className = 'rhythmPanel__head';
  const bpm = document.createElement('div');
  bpm.className = 'rhythmPanel__bpm';
  const confidence = document.createElement('div');
  confidence.className = 'rhythmPanel__confidence';

  const guess = document.createElement('div');
  guess.className = 'rhythmPanel__guess';

  const styles = document.createElement('div');
  styles.className = 'rhythmPanel__styles';

  const loop = document.createElement('div');
  loop.className = 'rhythmPanel__loop';

  const report = document.createElement('div');
  report.className = 'rhythmPanel__report';

  head.append(bpm, confidence);
  root.append(head, guess, styles, loop, report);

  const render = (state: SessionState): void => {
    const view = rhythmPanelView(state);
    bpm.textContent = view.bpmText;
    confidence.textContent = view.confidenceText;
    guess.textContent = view.guessText;
    report.textContent = view.reportText;

    const buttons = view.styles.map((style) => {
      const button = document.createElement('button');
      button.className = style.active ? 'chip chip--active' : 'chip';
      button.type = 'button';
      button.title = style.note;
      button.textContent = style.label;
      button.addEventListener('click', () => {
        session.setStyle(style.id);
      });
      return button;
    });
    styles.replaceChildren(...buttons);

    const cells = view.steps.map((step) => {
      const cell = document.createElement('span');
      cell.className = step.filled ? 'step step--hit' : 'step';
      if (step.isBeat) cell.classList.add('step--beat');
      cell.style.opacity = step.filled ? String(0.35 + 0.65 * step.strength) : '1';
      return cell;
    });
    loop.replaceChildren(...cells);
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
