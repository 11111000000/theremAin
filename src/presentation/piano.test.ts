import { describe, expect, it } from 'vitest';

import { pianoBlackKeys, pianoKeyForMidi, pianoKeys } from '~/presentation/piano';

describe('пианино', () => {
  it('две октавы: 14 белых и 10 чёрных клавиш', () => {
    expect(pianoKeys(60)).toHaveLength(14);
    expect(pianoBlackKeys(60)).toHaveLength(10);
  });

  it('первая клавиша — C с подписью октавы', () => {
    const keys = pianoKeys(60);
    expect(keys[0]).toEqual({ midi: 60, black: false, label: 'C4' });
    expect(keys[7]?.label).toBe('C5');
  });

  it('чёрные клавиши стоят на стыках белых', () => {
    const blacks = pianoBlackKeys(60);
    expect(blacks[0]).toEqual({ midi: 61, position: 1 / 14 });
  });

  it('текущая нота попадает в свою клавишу', () => {
    expect(pianoKeyForMidi(60, 60)?.black).toBe(false);
    expect(pianoKeyForMidi(61, 60)?.black).toBe(true);
    expect(pianoKeyForMidi(74, 60)?.midi).toBe(74);
    // Нота вне окна — null (окно следует за октавой ноты, но проверяем API).
    expect(pianoKeyForMidi(48, 60)).toBeNull();
  });
});
