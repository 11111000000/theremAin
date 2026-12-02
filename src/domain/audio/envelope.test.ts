import { describe, expect, it } from 'vitest';

import { DEFAULT_VOICE_GATE, updateVoiceGate } from '~/domain/audio/envelope';

describe('гейт голоса', () => {
  it('тишина держит гейт закрытым', () => {
    expect(updateVoiceGate(0, { open: false })).toEqual({ open: false });
  });

  it('громкий уровень открывает гейт', () => {
    expect(updateVoiceGate(0.5, { open: false })).toEqual({ open: true });
  });

  it('гистерезис: между порогами гейт держит состояние', () => {
    // 0.10: выше close (0.07), ниже open (0.14) — зона неопределённости.
    expect(updateVoiceGate(0.1, { open: true })).toEqual({ open: true });
    expect(updateVoiceGate(0.1, { open: false })).toEqual({ open: false });
  });

  it('открытый гейт закрывается только ниже closeLevel', () => {
    expect(updateVoiceGate(0.05, { open: true })).toEqual({ open: false });
  });

  it('битый уровень не меняет состояние', () => {
    expect(updateVoiceGate(Number.NaN, { open: true })).toEqual({ open: true });
  });

  it('пороги по умолчанию согласованы (open > close)', () => {
    expect(DEFAULT_VOICE_GATE.openLevel).toBeGreaterThan(DEFAULT_VOICE_GATE.closeLevel);
  });
});
