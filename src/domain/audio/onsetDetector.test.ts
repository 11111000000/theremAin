import { describe, expect, it } from 'vitest';

import {
  DEFAULT_ONSET_TUNE,
  feedOnsetFrame,
  initialOnsetDetectorState,
} from '~/domain/audio/onsetDetector';
import type { LevelFrame, OnsetEvent } from '~/domain/audio/types';

const level = (
  rms: number,
  atMs: number,
  centroidHz = 1000,
  highFreqRatio = 0.1,
): LevelFrame => ({
  rms,
  centroidHz,
  highFreqRatio,
  timestampMs: atMs,
});

/** Прогоняет кадры и собирает отданные удары. */
const run = (frames: readonly LevelFrame[]) => {
  let state = initialOnsetDetectorState();
  const onsets: OnsetEvent[] = [];
  for (const frame of frames) {
    const update = feedOnsetFrame(frame, state);
    state = update.state;
    if (update.onset !== null) onsets.push(update.onset);
  }
  return { state, onsets };
};

describe('feedOnsetFrame — тишина и всплески', () => {
  it('тишина не даёт ударов', () => {
    const { onsets } = run([
      level(0.0005, 0),
      level(0.0004, 50),
      level(0.0005, 100),
    ]);

    expect(onsets).toHaveLength(0);
  });

  it('резкий всплеск даёт удар в момент кадра', () => {
    const { onsets } = run([
      level(0.02, 0),
      level(0.5, 100, 120),
    ]);

    expect(onsets).toHaveLength(1);
    expect(onsets[0]?.atMs).toBe(100);
    expect(onsets[0]?.strength).toBeGreaterThan(0.8);
    expect(onsets[0]?.strength).toBeLessThanOrEqual(1);
    expect(onsets[0]?.confidence).toBeGreaterThan(0);
    expect(onsets[0]?.confidence).toBeLessThanOrEqual(1);
  });

  it('спад после удара не даёт второго срабатывания', () => {
    const { onsets } = run([
      level(0.02, 0),
      level(0.5, 100, 120),
      level(0.02, 200),
      level(0.02, 300),
    ]);

    expect(onsets).toHaveLength(1);
  });

  it('второй удар ближе minTransMs игнорируется', () => {
    const { state, onsets } = run([
      level(0.02, 0),
      level(0.5, 100, 120),
      level(0.5, 150, 120),
    ]);

    expect(onsets).toHaveLength(1);
    // Метка последнего удара не сдвинулась: игнорированный удар удара не был.
    expect(state.lastOnsetMs).toBe(100);
  });

  it('удар через minTransMs срабатывает', () => {
    const { onsets } = run([
      level(0.02, 0),
      level(0.5, 100, 120),
      level(0.5, 100 + DEFAULT_ONSET_TUNE.minTransMs, 120),
    ]);

    expect(onsets).toHaveLength(2);
    expect(onsets[1]?.atMs).toBe(100 + DEFAULT_ONSET_TUNE.minTransMs);
  });
});

describe('feedOnsetFrame — классификация по спектру', () => {
  it('низкий центроид — kick, высокий — hat, середина — snare', () => {
    const kick = run([level(0.02, 0), level(0.5, 100, 120)]).onsets;
    const snare = run([level(0.02, 0), level(0.5, 100, 800)]).onsets;
    const hat = run([level(0.02, 0), level(0.5, 100, 5000)]).onsets;

    expect(kick[0]?.kind).toBe('kick');
    expect(snare[0]?.kind).toBe('snare');
    expect(hat[0]?.kind).toBe('hat');
  });

  it('слабый (и потому короткий) удар — click', () => {
    const { onsets } = run([
      level(0.0005, 0),
      level(0.005, 100, 120),
    ]);

    expect(onsets).toHaveLength(1);
    expect(onsets[0]?.kind).toBe('click');
    expect(onsets[0]?.strength).toBeLessThan(0.3);
  });
});

describe('feedOnsetFrame — порог флюкса', () => {
  // Порог 20 дБ круглый: базовый уровень −20 дБ и всплеск до 0 дБ дают
  // ровно 20 дБ разницы, без ошибок округления.
  const tune = { ...DEFAULT_ONSET_TUNE, rmsFluxDb: 20, marginDb: 0 };

  it('флюкс ровно на пороге срабатывает', () => {
    const state = initialOnsetDetectorState();
    const quiet = feedOnsetFrame(level(0.1, 0), state, tune);
    const hit = feedOnsetFrame(level(1, 100, 120), quiet.state, tune);

    expect(hit.onset).not.toBeNull();
  });

  it('флюкс чуть ниже порога не срабатывает', () => {
    const state = initialOnsetDetectorState();
    const quiet = feedOnsetFrame(level(0.1, 0), state, tune);
    const hit = feedOnsetFrame(level(0.9, 100, 120), quiet.state, tune);

    expect(hit.onset).toBeNull();
  });

  it('флюкс выше порога даёт уверенность тем большую, чем он дальше порога', () => {
    const state = initialOnsetDetectorState();
    const near = feedOnsetFrame(level(1, 100, 120), feedOnsetFrame(level(0.1, 0), state, tune).state, tune);
    const far = feedOnsetFrame(level(1, 100, 120), feedOnsetFrame(level(0.01, 0), state, tune).state, tune);

    expect(near.onset?.confidence).toBe(0);
    expect(far.onset?.confidence).toBeGreaterThan(near.onset?.confidence ?? 0);
    expect(far.onset?.confidence).toBeLessThanOrEqual(1);
  });
});
