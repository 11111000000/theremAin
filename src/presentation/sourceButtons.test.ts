import { describe, expect, it } from 'vitest';

import { sourceButtonLabel } from '~/presentation/sourceButtons';

describe('кнопки источников', () => {
  it('подпись: выключено → «Включить», включено → «Выключить»', () => {
    expect(sourceButtonLabel('Камера', false)).toBe('Включить: Камера');
    expect(sourceButtonLabel('Камера', true)).toBe('Выключить: Камера');
  });
});
