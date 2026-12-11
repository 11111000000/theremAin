import { describe, expect, it } from 'vitest';

import { diatonicStep, isSharp, noteName, staffNoteView } from '~/presentation/staff';

describe('нотный стан: математика', () => {
  it('C4 — шаг 28 (счёт от C0 = 0)', () => {
    expect(diatonicStep(60)).toBe(28);
  });

  it('чёрная клавиша сидит на шаге предыдущей белой', () => {
    // На стане C# стоит там же, где C, — с диезом перед нотой.
    expect(diatonicStep(61)).toBe(diatonicStep(60));
    expect(diatonicStep(63)).toBe(diatonicStep(62));
  });

  it('диез распознаётся по pitch-классу', () => {
    expect(isSharp(61)).toBe(true);
    expect(isSharp(60)).toBe(false);
  });

  it('имя ноты — с октавой', () => {
    expect(noteName(60)).toBe('C4');
    expect(noteName(66)).toBe('F#4');
  });

  it('окно стана следует за октавой ноты', () => {
    const low = staffNoteView(60); // C4
    const high = staffNoteView(72); // C5
    expect(low.baseMidi).toBe(60);
    expect(high.baseMidi).toBe(72);
    expect(low.relStep).toBe(0);
    expect(high.relStep).toBe(0);
  });

  it('E4 базовой октавы — нижняя линейка (шаг 2)', () => {
    expect(staffNoteView(64).relStep).toBe(2);
  });
});
