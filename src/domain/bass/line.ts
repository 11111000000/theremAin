import { stepDurationMs } from '~/domain/grid/quantize';
import type { GridSpec } from '~/domain/grid/types';

/**
 * Линия баса: пульс под лупом (M3+, BackingBus по §9.1).
 *
 * Бас играет не «вместе с ударами», а САМ: ровная пульсация на долях даёт
 * лупу тело, без него удары висят в воздухе. Нота выбирается по ступени
 * пентатоники от корня — так линия звучит согласованно с любым ударным
 * ритмом, а не спорит с ним.
 *
 * Все числа — MIDI-номера: высота не зависит от темпа, темп задаёт сетка.
 */

/** Корень линии, MIDI: A2 (110 Гц) — бас слышен даже на ноутбуке. */
export const BASS_ROOT_MIDI = 45;

/** Ступени минорной пентатоники в полутонах от корня. */
export const BASS_SCALE: readonly number[] = [0, 3, 5, 7, 10];

/** Шаг баса в шагах сетки: 4 шага 1/16 — четверть. */
export const BASS_STEP_STEPS = 4;

/** Сколько шагов звучит нота баса. */
export const BASS_NOTE_STEPS = 3.5;

/** Ступень октавы вверх на сильной доле: такта слышно без акцента. */
export const BASS_ACCENT_SEMITONES = 7;

/** Нота линии баса: шаг в цикле, высота и длительность. */
export type BassNote = {
  /** Шаг в цикле лупа. */
  readonly step: number;
  /** Высота в MIDI. */
  readonly midi: number;
  /** Длительность в шагах сетки. */
  readonly durationSteps: number;
};

/**
 * Линия баса для лупа заданной длины.
 *
 * Нота на каждой доле (каждые 4 шага), высота — ступень пентатоники по
 * номеру доли; на сильной доле (шаг 0) — квинта вверх.
 *
 * Корень — параметр: по умолчанию A2 (нейтральный), а когда человек поёт,
 * приложение берёт его корень (`domain/bass/follow.ts`) и линия уходит в
 * ТОТОНАЛЬНОСТЬ голоса. Пентатоника остаётся минорной — так аккомпанемент
 * не спорит ни с какой тональностью.
 */
export const bassLine = (bars: number, rootMidi: number = BASS_ROOT_MIDI): readonly BassNote[] => {
  const totalSteps = Math.max(1, Math.trunc(bars)) * 16;
  const notes: BassNote[] = [];
  for (let step = 0; step < totalSteps; step += BASS_STEP_STEPS) {
    const beat = step / BASS_STEP_STEPS;
    const scaleStep = BASS_SCALE[beat % BASS_SCALE.length] ?? 0;
    const accent = step === 0 ? BASS_ACCENT_SEMITONES : 0;
    notes.push({
      step,
      midi: rootMidi + scaleStep + accent,
      durationSteps: BASS_NOTE_STEPS,
    });
  }
  return notes;
};

/** Нота баса, готовая к звучанию: время в мс аудио-часов. */
export type ScheduledBassNote = {
  readonly midi: number;
  readonly timeMs: number;
  readonly durationMs: number;
};

/**
 * Ноты баса, попадающие в окно планировщика [fromMs, toMs).
 *
 * Линия повторяется по кольцу лупа: нота шага s звучит в каждый момент
 * `s·stepMs + k·period`, где period — длина лупа. Окно планировщика мало, а
 * период лупа — секунды, поэтому в окно попадает не больше одного повтора.
 */
export const bassNotesInRange = (
  grid: GridSpec,
  bars: number,
  fromMs: number,
  toMs: number,
  rootMidi: number = BASS_ROOT_MIDI,
): readonly ScheduledBassNote[] => {
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs) return [];

  const stepMs = stepDurationMs(grid);
  const periodMs = Math.max(1, Math.trunc(bars)) * 16 * stepMs;
  const notes = bassLine(bars, rootMidi);

  const scheduled: ScheduledBassNote[] = [];
  for (const note of notes) {
    const baseMs = note.step * stepMs;
    const firstRepeat = Math.ceil((fromMs - baseMs) / periodMs);
    for (let repeat = firstRepeat; ; repeat += 1) {
      const timeMs = baseMs + repeat * periodMs;
      if (timeMs >= toMs) break;
      if (timeMs >= fromMs) {
        scheduled.push({
          midi: note.midi,
          timeMs,
          durationMs: note.durationSteps * stepMs,
        });
      }
    }
  }
  return scheduled.sort((a, b) => a.timeMs - b.timeMs);
};
