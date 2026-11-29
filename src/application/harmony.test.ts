import { describe, expect, it } from 'vitest';

import { createHarmony, HARMONY_LEVEL_CHANNEL } from '~/application/harmony';
import { STABLE_MS } from '~/domain/harmony/harmony';

const makeHarmony = () => {
  const played: { midi: number; durationMs: number; atMs: number | undefined }[] = [];
  let releases = 0;
  const harmony = createHarmony({
    port: {
      playHarmony: (midi, durationMs, atMs) => {
        played.push({ midi, durationMs, atMs });
      },
      releaseHarmony: () => {
        releases += 1;
      },
    },
  });
  const levels = (level: number): ReadonlyMap<string, number> =>
    new Map([[HARMONY_LEVEL_CHANNEL, level]]);
  return { harmony, played, levels, releases: () => releases };
};

describe('драйвер гармонии', () => {
  it('молчит, пока нота не устоялась', () => {
    const { harmony, played, levels } = makeHarmony();
    harmony.update({ midi: 69 }, levels(0.5), 1000);
    harmony.update({ midi: 69 }, levels(0.5), 1000 + STABLE_MS - 10);

    expect(played).toHaveLength(0);
  });

  it('устоявшаяся нота — квинта ниже', () => {
    const { harmony, played, levels } = makeHarmony();
    harmony.update({ midi: 69 }, levels(0.5), 1000);
    harmony.update({ midi: 69 }, levels(0.5), 1000 + STABLE_MS);

    expect(played).toHaveLength(1);
    expect(played[0]?.midi).toBe(62);
    expect(harmony.state().activeMidi).toBe(62);
    expect(harmony.state().interval).toBe(-7);
  });

  it('тихий голос гармонию не будит', () => {
    const { harmony, played, levels } = makeHarmony();
    harmony.update({ midi: 69 }, levels(0.05), 1000);
    harmony.update({ midi: 69 }, levels(0.05), 1000 + STABLE_MS * 4);

    expect(played).toHaveLength(0);
  });

  it('замолчал — гармония отпускает ноту', () => {
    const { harmony, played, levels, releases } = makeHarmony();
    harmony.update({ midi: 69 }, levels(0.5), 1000);
    harmony.update({ midi: 69 }, levels(0.5), 1000 + STABLE_MS);
    expect(played).toHaveLength(1);

    harmony.update({ midi: 69 }, levels(0), 2000);

    expect(releases()).toBe(1);
    expect(harmony.state().activeMidi).toBeNull();
  });

  it('новое слово — новая ступень гармонии', () => {
    const { harmony, played, levels } = makeHarmony();
    harmony.update({ midi: 69 }, levels(0.5), 1000);
    harmony.update({ midi: 69 }, levels(0.5), 1000 + STABLE_MS);
    harmony.update({ midi: 72 }, levels(0.5), 2000);
    harmony.update({ midi: 72 }, levels(0.5), 2000 + STABLE_MS);

    expect(played.map((note) => note.midi)).toEqual([62, 65]);
  });

  it('гармония переподтверждается, чтобы следовать за голосом', () => {
    const { harmony, played, levels } = makeHarmony();
    harmony.update({ midi: 69 }, levels(0.5), 1000);
    harmony.update({ midi: 69 }, levels(0.5), 1000 + STABLE_MS);
    harmony.update({ midi: 69 }, levels(0.5), 1000 + STABLE_MS + 800);

    expect(played).toHaveLength(2);
  });

  it('без голоса вообще — тишина', () => {
    const { harmony, played, levels } = makeHarmony();
    harmony.update(null, levels(0.5), 1000);
    harmony.update(null, levels(0.5), 5000);

    expect(played).toHaveLength(0);
  });
});
