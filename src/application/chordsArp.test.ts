import { afterEach, describe, expect, it, vi } from 'vitest';

import { arpIndex, createChordsArp } from '~/application/chordsArp';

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
    arp.setGate(true);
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
    arp.setGate(true);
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
    arp.setGate(true);
    arp.setEnabled(true);
    vi.advanceTimersByTime(1000);
    // Врата открыты, но аккорд не выбран: молчание.
    expect(played).toEqual([]);
  });
});

describe('рисунок арпеджио', () => {
  it('вверх: по кругу с корня', () => {
    expect(arpIndex('up', 0, 3)).toBe(0);
    expect(arpIndex('up', 2, 3)).toBe(2);
    expect(arpIndex('up', 3, 3)).toBe(0);
  });

  it('вниз: с вершины', () => {
    expect(arpIndex('down', 0, 3)).toBe(2);
    expect(arpIndex('down', 2, 3)).toBe(0);
    expect(arpIndex('down', 3, 3)).toBe(2);
  });

  it('маятник: 0,1,2,1,0,1…', () => {
    expect([0, 1, 2, 3, 4, 5].map((step) => arpIndex('pingpong', step, 3))).toEqual([0, 1, 2, 1, 0, 1]);
  });

  it('cyclePattern идёт по кругу: вверх → вниз → маятник', () => {
    const arp = createChordsArp({ port: { playHarmony: () => undefined, releaseHarmony: () => undefined } });
    expect(arp.state().pattern).toBe('up');
    expect(arp.cyclePattern()).toBe('down');
    expect(arp.cyclePattern()).toBe('pingpong');
    expect(arp.cyclePattern()).toBe('up');
  });
});
