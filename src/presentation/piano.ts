/**
 * Мини-пианино: две октавы, подсвечена текущая нота.
 *
 * Окно клавиатуры follows ноту (как у стана): база — октава текущей ноты.
 * Клавиши — DOM-узлы: их меньше тридцати, и перерисовка точки на каждом
 * кадре дешевле, чем canvas-цикл.
 */

/** Белые клавиши октавы по pitch-классу: C D E F G A B. */
const WHITE_PITCH_CLASSES: readonly number[] = [0, 2, 4, 5, 7, 9, 11];

/** Чёрные клавиши: pitch-класс и индекс белой, ПОСЛЕ которой они стоят. */
const BLACK_KEYS: readonly { readonly pc: number; readonly afterWhite: number }[] = [
  { pc: 1, afterWhite: 0 },
  { pc: 3, afterWhite: 1 },
  { pc: 6, afterWhite: 3 },
  { pc: 8, afterWhite: 4 },
  { pc: 10, afterWhite: 5 },
];

/** Две октавы пианино. */
export const PIANO_OCTAVES = 2;

export type PianoKey = {
  readonly midi: number;
  readonly black: boolean;
  /** Подпись: только C каждой октавы. */
  readonly label: string | null;
};

/** Клавиши пианино от базовой C. */
export const pianoKeys = (baseMidi: number): readonly PianoKey[] => {
  const keys: PianoKey[] = [];
  for (let octave = 0; octave < PIANO_OCTAVES; octave += 1) {
    for (let white = 0; white < 7; white += 1) {
      const midi = baseMidi + octave * 12 + WHITE_PITCH_CLASSES[white]!;
      keys.push({
        midi,
        black: false,
        label: white === 0 ? `C${Math.floor(midi / 12) - 1}` : null,
      });
    }
  }
  return keys;
};

/** Чёрные клавиши: midi и позиция в долях ширины (после какой белой). */
export const pianoBlackKeys = (baseMidi: number): readonly { readonly midi: number; readonly position: number }[] => {
  const keys: { midi: number; position: number }[] = [];
  for (let octave = 0; octave < PIANO_OCTAVES; octave += 1) {
    for (const black of BLACK_KEYS) {
      const afterWhite = octave * 7 + black.afterWhite;
      keys.push({
        midi: baseMidi + octave * 12 + black.pc,
        position: (afterWhite + 1) / (7 * PIANO_OCTAVES),
      });
    }
  }
  return keys;
};

/** Какая клавиша соответствует ноте; null — вне окна пианино. */
export const pianoKeyForMidi = (midi: number, baseMidi: number): PianoKey | null => {
  const rel = midi - baseMidi;
  if (rel < 0 || rel >= 12 * PIANO_OCTAVES) return null;
  const keys = pianoKeys(baseMidi);
  return keys.find((key) => key.midi === midi) ?? {
    midi,
    black: true,
    label: null,
  };
};

export type PianoOptions = {
  /** Текущая нота; null — подсветки нет. */
  readonly getNoteMidi: () => number | null;
};

export type Piano = {
  readonly element: HTMLElement;
  /** Перерисовать пианино по текущей ноте. */
  readonly render: () => void;
  readonly destroy: () => void;
};

/** Создать пианино. */
export const createPiano = (options: PianoOptions): Piano => {
  const root = document.createElement('div');
  root.className = 'piano';

  const whites = document.createElement('div');
  whites.className = 'piano__whites';
  const blacks = document.createElement('div');
  blacks.className = 'piano__blacks';
  root.append(whites, blacks);

  const render = (): void => {
    const midi = options.getNoteMidi();
    const baseMidi = midi === null ? 60 : Math.floor(midi / 12) * 12;
    const active = midi === null ? null : pianoKeyForMidi(midi, baseMidi);

    const whiteNodes = pianoKeys(baseMidi).map((key) => {
      const node = document.createElement('div');
      node.className = 'piano__white';
      const isActive = active !== null && !active.black && active.midi === key.midi;
      if (isActive) node.classList.add('piano__key--active');
      if (key.label !== null) {
        const label = document.createElement('span');
        label.className = 'piano__label';
        label.textContent = key.label;
        node.append(label);
      }
      return node;
    });
    whites.replaceChildren(...whiteNodes);

    const blackNodes = pianoBlackKeys(baseMidi).map((key) => {
      const node = document.createElement('div');
      node.className = 'piano__black';
      node.style.left = `calc(${key.position * 100}% - 0.45rem)`;
      const isActive = active !== null && active.black && active.midi === key.midi;
      if (isActive) node.classList.add('piano__key--active');
      return node;
    });
    blacks.replaceChildren(...blackNodes);
  };

  render();

  return {
    element: root,
    render,
    destroy: () => {
      root.replaceChildren();
    },
  };
};
