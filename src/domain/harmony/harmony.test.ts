import { describe, expect, it } from 'vitest';

import {
  FIFTH_BELOW_SEMITONES,
  FOURTH_ABOVE_SEMITONES,
  HARMONY_MAX_MIDI,
  HARMONY_MIN_MIDI,
  chooseHarmony,
  isStableNote,
} from '~/domain/harmony/harmony';

describe('chooseHarmony', () => {
  it('квинта вниз под голосом', () => {
    const choice = chooseHarmony(69);
    expect(choice?.midi).toBe(62);
    expect(choice?.interval).toBe(FIFTH_BELOW_SEMITONES);
  });

  it('у самого низа — кварта вверх, а не гул', () => {
    const choice = chooseHarmony(41);
    expect(choice?.interval).toBe(FOURTH_ABOVE_SEMITONES);
    expect(choice?.midi).toBe(46);
  });

  it('выше потолка гармонии — ничего не играем', () => {
    expect(chooseHarmony(HARMONY_MAX_MIDI + 12)).toBeNull();
  });

  it('нечисловая нота — null', () => {
    expect(chooseHarmony(Number.NaN)).toBeNull();
  });

  it('гармония всегда в пределах голоса', () => {
    for (let midi = 20; midi <= 110; midi += 1) {
      const choice = chooseHarmony(midi);
      if (choice === null) continue;
      expect(choice.midi).toBeGreaterThanOrEqual(HARMONY_MIN_MIDI);
      expect(choice.midi).toBeLessThanOrEqual(HARMONY_MAX_MIDI);
    }
  });
});

describe('isStableNote', () => {
  it('та же ступень — стабильна', () => {
    expect(isStableNote(69, 69)).toBe(true);
  });

  it('соседняя ступень — уже другая нота', () => {
    expect(isStableNote(69, 70)).toBe(false);
  });

  it('первого замера нет — стабильности нет', () => {
    expect(isStableNote(null, 69)).toBe(false);
  });

  it('битые значения — не стабильны', () => {
    expect(isStableNote(Number.NaN, 69)).toBe(false);
    expect(isStableNote(69, Number.NaN)).toBe(false);
  });
});
