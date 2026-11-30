/**
 * Аккорд из потока нот: штрих по струнам — это несколько нот рядом.
 *
 * Правило простое и честное про свои ограничения:
 *
 *  - **Окно.** Ноты, начавшиеся не дальше `CHORD_WINDOW_MS` друг от друга,
 *    считаются одним штрихом: человек проводит по струнам, и струны
 *    звучат каскадом.
 *  - **Разная высота.** Ноты сливаются в аккорд, только если их высоты
 *    различаются заметно (`CHORD_MIN_SEMITONES`): две ноты одной высоты
 *    рядом — это повторная атака одной струны, а не аккорд. Свист тоже
 *    не превращается в аккорд: у свиста высота одна.
 *
 * Это эвристика, а не анализ гармонии: она не определяет «мажор это или
 * минор» — она группирует одновременные ноты. Живая приёмка на гитаре
 * обязательна: трекинг тона по струнам шумнее, чем по свисту.
 */

/** Окно штриха, мс: ноты в нём — один каскад струн. */
export const CHORD_WINDOW_MS = 80;

/** Минимальная разница высот, полутона: меньше — та же струна. */
export const CHORD_MIN_SEMITONES = 3;

/** Нота-кандидат аккорда: момент, высота, длительность. */
export type ChordNote = {
  readonly atMs: number;
  readonly midi: number;
  readonly durationMs: number;
  /** Высоты аккорда по возрастанию: есть у уже слитого аккорда. */
  readonly midis?: readonly number[];
};

/** Могут ли две ноты быть частью одного аккорда. */
export const canFormChord = (a: ChordNote, b: ChordNote): boolean => {
  const timeOk = Math.abs(a.atMs - b.atMs) <= CHORD_WINDOW_MS;
  const pitchOk = Math.abs(a.midi - b.midi) >= CHORD_MIN_SEMITONES;
  return timeOk && pitchOk;
};

/**
 * Слить две ноты в аккорд.
 *
 * Момент — от более ранней ноты (штрих начинается, когда задета первая
 * струна), конец — от самой поздней, высоты — по возрастанию без повторов.
 */
export const mergeChordNotes = (a: ChordNote, b: ChordNote): ChordNote => {
  const atMs = Math.min(a.atMs, b.atMs);
  const endMs = Math.max(a.atMs + a.durationMs, b.atMs + b.durationMs);
  // Сливаем ВСЕ высоты обеих сторон: вторая сторона может быть уже аккордом
  // (третья струна штриха), и её голоса терять нельзя.
  const midis = [...new Set([...(a.midis ?? [a.midi]), ...(b.midis ?? [b.midi])])].sort((x, y) => x - y);
  return { atMs, midi: midis[0] ?? a.midi, durationMs: endMs - atMs, midis };
};
