/**
 * Нотный стан: текущая нота на пяти линейках.
 *
 * Окно стана ПОДРУБАЕТСЯ к текущей ноте: показываются две октавы от
 * октавы, в которой играет нота. Иначе голос терменвокса (диапазон
 * шире четырёх октав) уезжал бы за стан, и нота почти всегда была бы
 * вне поля.
 *
 * Чистая математика (`staffNoteView`) отделена от SVG: диатонический шаг
 * и положение точки проверяются тестами без DOM.
 */

/** Белые клавиши октавы: индекс «белизны» для каждого pitch-класса. */
const WHITE_INDEX: readonly number[] = [0, -1, 1, -1, 2, 3, -1, 4, -1, 5, -1, 6];

/** pitch-классы с диезом. */
const SHARP_PITCH_CLASSES: readonly number[] = [1, 3, 6, 8, 10];

/** Названия нот по pitch-классу. */
const NAMES: readonly string[] = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/** Диез ли это нота. */
export const isSharp = (midi: number): boolean => SHARP_PITCH_CLASSES.includes(((midi % 12) + 12) % 12);

/**
 * Диатонический шаг ноты: C4 (MIDI 60) — шаг 28.
 *
 * Счёт от C0 = 0: каждый белый шаг +1, чёрные клавиши делят шаг с
 * предыдущей белой (C#4 — тот же шаг 26, что и C4... нет: тот же, что
 * D4? — см. test: чёрная клавиша сидит на шаге ВЕРХНЕЙ белой).
 */
export const diatonicStep = (midi: number): number => {
  const octave = Math.floor(midi / 12) - 1;
  const pc = ((midi % 12) + 12) % 12;
  const white = WHITE_INDEX[pc] ?? 0;
  // Чёрная клавиша живёт на шаге ПРЕДЫДУЩЕЙ белой: на стане C# стоит
  // на линейке C, с диезом перед нотой.
  const step = white < 0 ? (WHITE_INDEX[pc - 1] ?? 0) : white;
  return octave * 7 + step;
};

/** Имя ноты: «C4», «F#5». */
export const noteName = (midi: number): string => {
  const pc = ((midi % 12) + 12) % 12;
  const octave = Math.floor(midi / 12) - 1;
  return `${NAMES[pc] ?? 'C'}${octave}`;
};

/** Вид ноты на стане. */
export type StaffNoteView = {
  /** Базовая октава окна: стан показывает от C(base) до B(base+1). */
  readonly baseMidi: number;
  /** Шаг ноты относительно нижней C окна (0 = нижняя C, 14 = верхняя C). */
  readonly relStep: number;
  /** Диез ли нота. */
  readonly sharp: boolean;
  /** Подпись ноты. */
  readonly label: string;
};

/** Представление ноты на стане. */
export const staffNoteView = (midi: number): StaffNoteView => {
  const baseMidi = Math.floor(midi / 12) * 12;
  return {
    baseMidi,
    relStep: diatonicStep(midi) - diatonicStep(baseMidi),
    sharp: isSharp(midi),
    label: noteName(midi),
  };
};

export type StaffOptions = {
  /** Текущая нота; null — стан пустой (руки нет). */
  readonly getNoteMidi: () => number | null;
};

export type Staff = {
  readonly element: SVGSVGElement;
  /** Перерисовать стан по текущей ноте. */
  readonly render: () => void;
  readonly destroy: () => void;
};

/** Геометрия стана: ширина, высота, зазор линеек — в px. */
const WIDTH = 320;
const HEIGHT = 84;
const LINE_GAP = 12;
const LINES = 5;

/** Создать нотный стан. */
export const createStaff = (options: StaffOptions): Staff => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${WIDTH} ${HEIGHT}`);
  svg.setAttribute('class', 'staff');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'Нотный стан: текущая нота');

  const ns = 'http://www.w3.org/2000/svg';

  const render = (): void => {
    svg.replaceChildren();
    const staffTop = 24;
    for (let i = 0; i < LINES; i += 1) {
      const line = document.createElementNS(ns, 'line');
      const y = staffTop + i * LINE_GAP;
      line.setAttribute('x1', '0');
      line.setAttribute('x2', String(WIDTH));
      line.setAttribute('y1', String(y));
      line.setAttribute('y2', String(y));
      line.setAttribute('stroke', 'currentColor');
      line.setAttribute('stroke-opacity', '0.45');
      svg.append(line);
    }

    const midi = options.getNoteMidi();
    if (midi === null) return;

    const view = staffNoteView(midi);
    // Нижняя линейка стана — E4 базовой октавы: шаг E = базовая C + 2.
    const bottomLineY = staffTop + (LINES - 1) * LINE_GAP;
    const baseStepE = diatonicStep(view.baseMidi + 4); // E
    const noteY = bottomLineY - (diatonicStep(midi) - baseStepE) * (LINE_GAP / 2);

    // Добавочные линейки для нот вне пяти.
    const belowBottom = diatonicStep(midi) < baseStepE;
    const aboveTop = diatonicStep(midi) > baseStepE + 8;
    if (belowBottom || aboveTop) {
      const ledgerY = noteY;
      const ledger = document.createElementNS(ns, 'line');
      ledger.setAttribute('x1', '16');
      ledger.setAttribute('x2', '56');
      ledger.setAttribute('y1', String(ledgerY));
      ledger.setAttribute('y2', String(ledgerY));
      ledger.setAttribute('stroke', 'currentColor');
      svg.append(ledger);
    }

    const accidental = document.createElementNS(ns, 'text');
    accidental.setAttribute('x', '34');
    accidental.setAttribute('y', String(noteY + 5));
    accidental.setAttribute('font-size', '18');
    accidental.textContent = view.sharp ? '♯' : '';
    svg.append(accidental);

    const dot = document.createElementNS(ns, 'circle');
    dot.setAttribute('cx', '52');
    dot.setAttribute('cy', String(noteY));
    dot.setAttribute('r', '7');
    dot.setAttribute('fill', 'var(--fg, #e8e6e3)');
    svg.append(dot);

    const label = document.createElementNS(ns, 'text');
    label.setAttribute('x', String(WIDTH - 8));
    label.setAttribute('y', '16');
    label.setAttribute('text-anchor', 'end');
    label.setAttribute('font-size', '14');
    label.setAttribute('fill', 'currentColor');
    label.textContent = view.label;
    svg.append(label);
  };

  render();

  return {
    element: svg,
    render,
    destroy: () => {
      svg.replaceChildren();
    },
  };
};
