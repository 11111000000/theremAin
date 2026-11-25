/**
 * Оверлей ритма: сетка лупа и вердикты ударов.
 *
 * Как и индикатор, оверлей разделён на два слоя: `rhythmView` — чистая
 * функция «состояние → что показать» (тестируется без DOM), `createOverlay`
 * — DOM. Логика ритма живёт не здесь: оверлей только рисует то, что уже
 * решил домен.
 */

import type { Session, SessionState } from '~/application/session';
import { stepCoordinates, stepsInLoop } from '~/domain/pattern/loop';

/** Один шаг сетки в представлении. */
export type RhythmStepView = {
  /** Есть ли удар в этом шаге лупа. */
  readonly filled: boolean;
  /** Сила удара, 0…1: чем сильнее, тем ярче клетка. */
  readonly strength: number;
  /** Начало доли: метка, по которой глаз находит сетку. */
  readonly isBeat: boolean;
};

/** Оверлей ритма целиком. */
export type RhythmOverlayView = {
  /** Шаги лупа по порядку. */
  readonly steps: readonly RhythmStepView[];
  /** Вердикт последнего удара: «точно», «раньше 45 мс», «мимо 140 мс». */
  readonly hitText: string;
  /** Отчёт по серии: попадания и средняя ошибка. */
  readonly reportText: string;
};

/** Максимальная средняя ошибка, которая ещё «мс»: дальше — «с». */
const MILLISECONDS_LIMIT = 999;

const VERDICT_TEXT: Record<string, string> = {
  tight: 'точно',
  early: 'раньше',
  late: 'позже',
  off: 'мимо',
};

/** Вердикт удара: слово + величина смещения. */
const hitTextOf = (hit: SessionState['rhythm']['lastHit']): string => {
  if (hit === null) return '—';
  const word = VERDICT_TEXT[hit.verdict] ?? 'мимо';
  const abs = Math.abs(hit.deltaMs);
  if (!Number.isFinite(abs)) return `${word}`;
  return `${word} ${Math.round(abs)} мс`;
};

/** Отчёт по серии ударов: попадания и средняя ошибка. */
const reportTextOf = (report: SessionState['rhythm']['report']): string => {
  if (report.total === 0) return 'ударов пока нет';
  const mean = Math.min(Math.round(report.meanAbsDeltaMs), MILLISECONDS_LIMIT);
  return `в ритме ${report.hits}/${report.total} · ошибка ${mean} мс`;
};

/**
 * Представление ритма для оверлея.
 *
 * Клетка шага — не кнопка: оверлей показывает ритм, а не вводит его.
 * Ввод ударов — дело микрофона (и будущих адаптеров), иначе оверлей
 * превратился бы в ещё один источник, мимо шины.
 */
export const rhythmView = (state: SessionState): RhythmOverlayView => {
  const { pattern, lastHit, report } = state.rhythm;
  const total = stepsInLoop(pattern);

  const steps: RhythmStepView[] = [];
  for (let step = 0; step < total; step += 1) {
    const hit = pattern.hits.find((item) => item.step === step);
    const coordinates = stepCoordinates(step);
    steps.push({
      filled: hit !== undefined,
      strength: hit?.strength ?? 0,
      isBeat: coordinates.step === 0,
    });
  }

  return {
    steps,
    hitText: hitTextOf(lastHit),
    reportText: reportTextOf(report),
  };
};

export type RhythmOverlayOptions = {
  readonly session: Session;
};

export type RhythmOverlay = {
  /** Элемент оверлея: его вставляет оркестратор. */
  readonly element: HTMLElement;
  /** Отписаться и убрать слушателей. */
  readonly destroy: () => void;
};

/** Создать оверлей ритма над сессией. */
export const createRhythmOverlay = (options: RhythmOverlayOptions): RhythmOverlay => {
  const { session } = options;

  const root = document.createElement('div');
  root.className = 'rhythm';

  const steps = document.createElement('div');
  steps.className = 'rhythm__steps';

  const hit = document.createElement('div');
  hit.className = 'rhythm__hit';

  const report = document.createElement('div');
  report.className = 'rhythm__report';

  root.append(steps, hit, report);

  const render = (state: SessionState): void => {
    const view = rhythmView(state);

    // Пересборка, а не точечные правки: шагов не больше 128, а diff ради
    // 128 клеток — сложность без измеримой пользы.
    const cells = view.steps.map((step) => {
      const cell = document.createElement('span');
      cell.className = step.filled ? 'rhythm__step rhythm__step--hit' : 'rhythm__step';
      if (step.isBeat) cell.classList.add('rhythm__step--beat');
      cell.style.opacity = step.filled ? String(0.35 + 0.65 * step.strength) : '1';
      return cell;
    });
    steps.replaceChildren(...cells);

    hit.textContent = view.hitText;
    report.textContent = view.reportText;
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
