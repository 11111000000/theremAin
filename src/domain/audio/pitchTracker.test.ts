import { describe, expect, it } from 'vitest';

import {
  DEFAULT_PITCH_TUNE,
  closePitchNote,
  feedPitchFrame,
  initialPitchTrackerState,
} from '~/domain/audio/pitchTracker';
import type { PitchFrame, TrackedNote } from '~/domain/audio/types';

const pitched = (
  hz: number,
  atMs: number,
  extra: { readonly clarity?: number; readonly rms?: number } = {},
): PitchFrame => ({
  hz,
  clarity: extra.clarity ?? 0.95,
  rms: extra.rms ?? 0.2,
  timestampMs: atMs,
});

const silenced = (atMs: number): PitchFrame => ({
  hz: null,
  clarity: 0,
  rms: 0.001,
  timestampMs: atMs,
});

/** Прогоняет кадры и собирает отданные ноты. */
const run = (frames: readonly PitchFrame[]) => {
  let state = initialPitchTrackerState();
  const notes: TrackedNote[] = [];
  for (const frame of frames) {
    const update = feedPitchFrame(frame, state);
    state = update.state;
    if (update.note !== null) notes.push(update.note);
  }
  return { state, notes };
};

describe('feedPitchFrame — отбраковка кадров', () => {
  it('кадр без частоты не даёт высоты и не открывает ноту', () => {
    const update = feedPitchFrame(silenced(0), initialPitchTrackerState());

    expect(update.smoothedMidi).toBeNull();
    expect(update.note).toBeNull();
    expect(update.state.open).toBeNull();
  });

  it('тишина по RMS отвергает кадр даже с хорошей частотой', () => {
    const update = feedPitchFrame(
      pitched(440, 0, { rms: DEFAULT_PITCH_TUNE.silenceGate - 0.001 }),
      initialPitchTrackerState(),
    );

    expect(update.smoothedMidi).toBeNull();
    expect(update.state.open).toBeNull();
  });

  it('низкая clarity отвергает кадр', () => {
    const update = feedPitchFrame(
      pitched(440, 0, { clarity: DEFAULT_PITCH_TUNE.clarityGate - 0.01 }),
      initialPitchTrackerState(),
    );

    expect(update.smoothedMidi).toBeNull();
    expect(update.state.open).toBeNull();
  });

  it('принимает кадр ровно на порогах silenceGate и clarityGate', () => {
    const update = feedPitchFrame(
      pitched(440, 0, { rms: DEFAULT_PITCH_TUNE.silenceGate, clarity: DEFAULT_PITCH_TUNE.clarityGate }),
      initialPitchTrackerState(),
    );

    expect(update.smoothedMidi).toBeCloseTo(69, 6);
    expect(update.state.open).not.toBeNull();
  });

  it('отвергает частоту вне диапазона и принимает его границы', () => {
    const state = initialPitchTrackerState();

    expect(feedPitchFrame(pitched(DEFAULT_PITCH_TUNE.minHz - 1, 0), state).smoothedMidi).toBeNull();
    expect(feedPitchFrame(pitched(DEFAULT_PITCH_TUNE.maxHz + 1, 0), state).smoothedMidi).toBeNull();
    expect(feedPitchFrame(pitched(DEFAULT_PITCH_TUNE.minHz, 0), state).smoothedMidi).not.toBeNull();
    expect(feedPitchFrame(pitched(DEFAULT_PITCH_TUNE.maxHz, 0), state).smoothedMidi).not.toBeNull();
  });
});

describe('feedPitchFrame — сегментация нот', () => {
  it('собирает стабильную ноту длиннее minNoteMs', () => {
    let state = initialPitchTrackerState();
    for (const atMs of [0, 40, 80, 120, 160]) {
      state = feedPitchFrame(pitched(440, atMs), state).state;
    }
    // Сигнал пропал: нота ждёт решения о склейке.
    state = feedPitchFrame(silenced(200), state).state;
    state = closePitchNote(state, 200);
    const update = feedPitchFrame(silenced(240), state);

    expect(update.note).not.toBeNull();
    expect(update.note?.midi).toBe(69);
    expect(update.note?.cents).toBeCloseTo(0, 6);
    expect(update.note?.startMs).toBe(0);
    expect(update.note?.durationMs).toBe(160);
    expect(update.note?.vibratoCents).toBeCloseTo(0, 6);
  });

  it('не отдаёт ноту короче minNoteMs', () => {
    let state = initialPitchTrackerState();
    state = feedPitchFrame(pitched(440, 0), state).state;
    state = feedPitchFrame(silenced(40), state).state;
    state = closePitchNote(state, 40);
    const update = feedPitchFrame(silenced(80), state);

    expect(update.note).toBeNull();
  });

  it('склеивает ноту при провале сигнала в пределах noteMergeWindowMs', () => {
    let state = initialPitchTrackerState();
    for (const atMs of [0, 50, 100]) {
      state = feedPitchFrame(pitched(440, atMs), state).state;
    }
    state = feedPitchFrame(silenced(150), state).state;
    // Провал ровно в окно склейки — нота продолжается, а не начинается заново.
    state = feedPitchFrame(pitched(440, 200), state).state;
    state = feedPitchFrame(silenced(250), state).state;
    state = closePitchNote(state, 250);
    const update = feedPitchFrame(silenced(300), state);

    expect(update.note).not.toBeNull();
    expect(update.note?.startMs).toBe(0);
    expect(update.note?.durationMs).toBe(200);
  });

  it('разрывает ноту при провале длиннее noteMergeWindowMs', () => {
    const { state, notes } = run([
      pitched(440, 0),
      pitched(440, 50),
      pitched(440, 100),
      silenced(150),
      pitched(440, 400),
      pitched(440, 450),
      pitched(440, 500),
      silenced(550),
    ]);
    const closed = closePitchNote(state, 550);
    const update = feedPitchFrame(silenced(600), closed);

    expect(notes).toHaveLength(1);
    expect(notes[0]?.startMs).toBe(0);
    expect(notes[0]?.durationMs).toBe(100);
    expect(update.note).not.toBeNull();
    expect(update.note?.startMs).toBe(400);
    expect(update.note?.durationMs).toBe(100);
  });

  it('колебания высоты видны в vibratoCents', () => {
    let state = initialPitchTrackerState();
    const hzPattern = [440, 440, 440, 460, 460, 460, 440, 440, 440];
    hzPattern.forEach((hz, index) => {
      state = feedPitchFrame(pitched(hz, index * 40), state).state;
    });
    state = feedPitchFrame(silenced(400), state).state;
    state = closePitchNote(state, 400);
    const update = feedPitchFrame(silenced(440), state);

    expect(update.note).not.toBeNull();
    expect(update.note?.midi).toBe(69);
    expect(update.note?.vibratoCents).toBeGreaterThan(0);
    expect(update.note?.vibratoCents).toBeLessThan(DEFAULT_PITCH_TUNE.noteVarianceCents);
  });
});

describe('closePitchNote', () => {
  it('закрывает открытую ноту и отдаёт её следующим кадром', () => {
    let state = initialPitchTrackerState();
    for (const atMs of [0, 50, 100, 150]) {
      state = feedPitchFrame(pitched(440, atMs), state).state;
    }

    const closed = closePitchNote(state, 200);
    expect(closed.open).toBeNull();

    const update = feedPitchFrame(silenced(240), closed);
    expect(update.note).not.toBeNull();
    expect(update.note?.durationMs).toBe(200);
  });

  it('отбрасывает ноту короче minNoteMs', () => {
    let state = initialPitchTrackerState();
    state = feedPitchFrame(pitched(440, 0), state).state;
    state = feedPitchFrame(pitched(440, 40), state).state;

    const closed = closePitchNote(state, 60);
    const update = feedPitchFrame(silenced(80), closed);

    expect(update.note).toBeNull();
  });

  it('на состоянии без открытой ноты ничего не меняет', () => {
    const state = initialPitchTrackerState();
    expect(closePitchNote(state, 1000)).toBe(state);
  });
});
