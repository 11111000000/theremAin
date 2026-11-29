import { describe, expect, it } from 'vitest';

import { createBassDriver } from '~/application/bassDriver';
import { STABLE_MS } from '~/domain/harmony/harmony';
import { VOICE_LEVEL_CHANNEL } from '~/application/voiceLevel';

const makeBass = () => {
  const played: { midi: number; durationMs: number; atMs: number | undefined }[] = [];
  let releases = 0;
  const bass = createBassDriver({
    port: {
      playNote: (midi, durationMs, atMs) => {
        played.push({ midi, durationMs, atMs });
      },
      releaseBass: () => {
        releases += 1;
      },
    },
  });
  const levels = (level: number): ReadonlyMap<string, number> =>
    new Map([[VOICE_LEVEL_CHANNEL, level]]);
  return { bass, played, levels, releases: () => releases };
};

describe('драйвер баса', () => {
  it('молчит, пока нота не устоялась', () => {
    const { bass, played, levels } = makeBass();
    bass.update({ midi: 69 }, levels(0.5), 1000);
    bass.update({ midi: 69 }, levels(0.5), 1000 + STABLE_MS - 10);

    expect(played).toHaveLength(0);
    expect(bass.rootMidi()).toBeNull();
  });

  it('устоявшийся голос — корень на октаву ниже и дрон', () => {
    const { bass, played, levels } = makeBass();
    bass.update({ midi: 69 }, levels(0.5), 1000);
    bass.update({ midi: 69 }, levels(0.5), 1000 + STABLE_MS);

    // A4 (69) → A2 (45).
    expect(played[0]?.midi).toBe(45);
    expect(played[0]?.durationMs).toBeGreaterThan(1000);
    expect(bass.rootMidi()).toBe(45);
  });

  it('дрон держится, пока голос держится', () => {
    const { bass, played, levels } = makeBass();
    bass.update({ midi: 69 }, levels(0.5), 1000);
    bass.update({ midi: 69 }, levels(0.5), 1000 + STABLE_MS);
    bass.update({ midi: 69 }, levels(0.5), 1000 + STABLE_MS + 2500);

    expect(played.length).toBeGreaterThanOrEqual(2);
    expect(played.at(-1)?.midi).toBe(45);
  });

  it('замолчал — бас отпускает ноту', () => {
    const { bass, played, levels, releases } = makeBass();
    bass.update({ midi: 69 }, levels(0.5), 1000);
    bass.update({ midi: 69 }, levels(0.5), 1000 + STABLE_MS);
    expect(played).toHaveLength(1);

    bass.update({ midi: 69 }, levels(0), 3000);

    expect(releases()).toBe(1);
    expect(bass.rootMidi()).toBeNull();
    expect(bass.state().droneMidi).toBeNull();
  });

  it('новое слово — новый корень: тональность едет за голосом', () => {
    const { bass, played, levels } = makeBass();
    bass.update({ midi: 69 }, levels(0.5), 1000);
    bass.update({ midi: 69 }, levels(0.5), 1000 + STABLE_MS);
    bass.update({ midi: 72 }, levels(0.5), 4000);
    bass.update({ midi: 72 }, levels(0.5), 4000 + STABLE_MS);

    // C5 (72) → C3 (48)... но 48 выше потолка баса (47): берётся C2 (36).
    expect(played.at(-1)?.midi).toBe(36);
    expect(bass.rootMidi()).toBe(36);
  });

  it('тихий голос бас не будит', () => {
    const { bass, played, levels } = makeBass();
    bass.update({ midi: 69 }, levels(0.05), 1000);
    bass.update({ midi: 69 }, levels(0.05), 1000 + STABLE_MS * 4);

    expect(played).toHaveLength(0);
  });
});
