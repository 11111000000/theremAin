import type { MelodyLoop } from '~/domain/melody/types';

/**
 * Гармония из мелодии: корни аккордов на доли цикла (IDEAS §1).
 *
 * Идея: бас должен вести МЕЛОДИЮ, а не метроном. Из записанных нот цикла
 * выводится, какой аккорд звучит на каждой доле, и бас идёт по этим корням.
 *
 * Алгоритм — объяснение аккордом, а не «самая частая нота»: для каждого
 * кандидата-корня считается, сколько звучания он объясняет как трезвучие
 * (корень, терция большая или малая, квинта). У трезвучия до-мажор C-E-G
 * только C объясняет все три ноты (E объясняет E-G, G — ничего лишнего), у
 * ля-минора A-C-E корнем выходит A. Двухзвучные созвучия объясняет нижний
 * объяснитель — это честная эвристика, а не теория гармонии.
 *
 * Вес ноты — длительность её перекрытия с долей: длинная нота весит больше
 * проходной. Доля без нот наследует корень предыдущей: гармония не должна
 * прыгать в «ничто» на пустой доле.
 */

/** Аккорд одной доли цикла. */
export type ChordBeat = {
  /** Номер доли в цикле. */
  readonly beat: number;
  /**
   * Корень аккорда, pitch class 0…11; null — мелодии нет ни в этой доле,
   * ни раньше (наследовать нечего).
   */
  readonly rootPc: number | null;
};

/** Интервалы объяснения: большая терция, малая терция, квинта. */
const EXPLAINING_INTERVALS: readonly number[] = [4, 3, 7];

const pc = (midi: number): number => ((midi % 12) + 12) % 12;

/**
 * Выбрать корень по весам pitch class.
 *
 * Score кандидата — суммарный вес всех нот, которые он объясняет. Ничья
 * разрешается в пользу кандидата с большим собственным весом (низ объясняет
 * верх чаще, чем наоборот), затем — меньшего номера: детерминизм.
 */
const chooseRoot = (weights: ReadonlyMap<number, number>): number | null => {
  if (weights.size === 0) return null;

  let best = -1;
  let bestSelf = -1;
  let bestScore = -1;
  for (const [candidate, selfWeight] of weights) {
    let score = 0;
    for (const [pitch, weight] of weights) {
      const interval = (pitch - candidate + 12) % 12;
      if (interval === 0 || EXPLAINING_INTERVALS.includes(interval)) {
        score += weight;
      }
    }
    if (score > bestScore || (score === bestScore && selfWeight > bestSelf)) {
      best = candidate;
      bestScore = score;
      bestSelf = selfWeight;
    } else if (score === bestScore && selfWeight === bestSelf && candidate < best) {
      best = candidate;
    }
  }

  return best >= 0 ? best : null;
};

/**
 * Корни аккордов по долям цикла.
 *
 * Нота «звучит в доле», если её отрезок [фаза, фаза+длительность]
 * пересекается с окном доли — длинная нота держит гармонию на всём своём
 * протяжении, а не только в момент атаки.
 */
export const chordRootsForCycle = (
  melody: MelodyLoop,
  cycleStartMs: number,
  cycleMs: number,
  beats: number,
): readonly ChordBeat[] => {
  if (!Number.isFinite(cycleMs) || cycleMs <= 0 || beats <= 0) return [];

  const beatMs = cycleMs / beats;
  const result: ChordBeat[] = [];
  let carried: number | null = null;

  for (let beat = 0; beat < beats; beat += 1) {
    const startMs = cycleStartMs + beat * beatMs;
    const endMs = startMs + beatMs;

    const weights = new Map<number, number>();
    for (const note of melody.notes) {
      const phaseMs = ((note.atMs - cycleStartMs) % cycleMs + cycleMs) % cycleMs;
      const noteStartMs = cycleStartMs + phaseMs;
      const noteEndMs = noteStartMs + note.durationMs;
      const overlapMs = Math.min(noteEndMs, endMs) - Math.max(noteStartMs, startMs);
      if (overlapMs <= 0) continue;
      // Штрих несёт ВЕСЬ аккорд в midis: гармония штриха — это все его
      // высоты, а не только нижняя.
      const pitches = note.midis === undefined ? [note.midi] : [...note.midis, note.midi];
      for (const midi of pitches) {
        const pitch = pc(midi);
        weights.set(pitch, (weights.get(pitch) ?? 0) + overlapMs);
      }
    }

    // Явный тип: carried выводится из root, и без аннотации TS видит цикл.
    const root: number | null = chooseRoot(weights) ?? carried;
    carried = root;
    result.push({ beat, rootPc: root });
  }

  return result;
};
