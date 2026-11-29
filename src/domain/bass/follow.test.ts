import { describe, expect, it } from 'vitest';

import {
  BASS_ROOT_MAX_MIDI,
  BASS_ROOT_MIN_MIDI,
  bassRootFor,
} from '~/domain/bass/follow';

describe('bassRootFor — корень баса под голосом', () => {
  it('берёт октаву ниже голоса', () => {
    // A4 (69) → A2 (45): это и есть «подыгрывание» басом.
    expect(bassRootFor(69)).toBe(45);
  });

  it('корень всегда ниже голоса и в диапазоне баса', () => {
    for (let midi = 24; midi <= 96; midi += 1) {
      const root = bassRootFor(midi);
      if (root === null) continue;
      expect(root).toBeLessThan(midi);
      expect(root).toBeGreaterThanOrEqual(BASS_ROOT_MIN_MIDI);
      expect(root).toBeLessThanOrEqual(BASS_ROOT_MAX_MIDI);
    }
  });

  it('низкий голос — корень ещё ниже, но не за пределом баса', () => {
    const root = bassRootFor(45);
    expect(root).not.toBeNull();
    expect(root!).toBeGreaterThanOrEqual(BASS_ROOT_MIN_MIDI);
    expect(root!).toBeLessThan(45);
  });

  it('высокий голос — корень на две октавы ниже, чтобы бас остался басом', () => {
    // A5 (81) → A2 (45): A3 (57) был бы уже не басом.
    expect(bassRootFor(81)).toBe(45);
  });

  it('нечисловая нота — null', () => {
    expect(bassRootFor(Number.NaN)).toBeNull();
  });
});
