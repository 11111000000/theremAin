import { afterEach, describe, expect, it, vi } from 'vitest';

import { createChordsArp } from '~/application/chordsArp';

describe('арпеджио аккордов', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('шагает по тонам аккорда и замыкает круг', () => {
    vi.useFakeTimers();
    const played: number[] = [];
    const arp = createChordsArp({
      port: {
        playHarmony: (midi) => played.push(midi),
        releaseHarmony: () => undefined,
      },
    });

    arp.setChord([57, 61, 64]);
    arp.setEnabled(true);

    // Первый тон звучит сразу, дальше — по шагу 280 мс.
    expect(played).toEqual([57]);
    vi.advanceTimersByTime(280);
    expect(played).toEqual([57, 61]);
    vi.advanceTimersByTime(280 * 2);
    expect(played).toEqual([57, 61, 64, 57]);
  });

  it('смена аккорда начинает с корня, выключение отпускает голос', () => {
    vi.useFakeTimers();
    const played: number[] = [];
    let released = 0;
    const arp = createChordsArp({
      port: {
        playHarmony: (midi) => played.push(midi),
        releaseHarmony: () => {
          released += 1;
        },
      },
    });

    arp.setChord([57, 61, 64]);
    arp.setEnabled(true);
    arp.setChord([64, 69, 71]);
    // Проверяем и отпускание: см. expect ниже.
    expect(released).toBe(0);
    // Новый аккорд — арпеджио заново с корня на ближайшем шаге.
    vi.advanceTimersByTime(280);
    expect(played.at(-1)).toBe(64);

    arp.setEnabled(false);
    expect(released).toBe(1);
    const before = played.length;
    vi.advanceTimersByTime(1000);
    expect(played.length).toBe(before);
  });

  it('без аккорда арпеджио молчит', () => {
    vi.useFakeTimers();
    const played: number[] = [];
    const arp = createChordsArp({
      port: { playHarmony: (midi) => played.push(midi), releaseHarmony: () => undefined },
    });
    arp.setEnabled(true);
    vi.advanceTimersByTime(1000);
    expect(played).toEqual([]);
  });
});
