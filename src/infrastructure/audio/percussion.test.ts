import { describe, expect, it } from 'vitest';

import { createPercussionVoice } from '~/infrastructure/audio/percussion';
import {
  MockAudioContext,
  lastCall,
  nodesOfKind,
} from '~/infrastructure/audio/testing/audioGraphMock';
import type { MockAudioNode, MockAudioParam } from '~/infrastructure/audio/testing/audioGraphMock';

/** Параметр узла по имени; отсутствие параметра — ошибка теста. */
const paramOf = (node: MockAudioNode, name: string): MockAudioParam => {
  const param = node.params[name];
  if (param === undefined) throw new Error(`у узла ${node.kind} нет параметра ${name}`);
  return param;
};

/** Выход перкуссии, скрытый за настоящим типом Web Audio. */
const outputOf = (voice: { readonly output: GainNode }): MockAudioNode =>
  voice.output as unknown as MockAudioNode;

const setup = () => {
  const mock = new MockAudioContext();
  const ctx = mock as unknown as AudioContext;
  const voice = createPercussionVoice(ctx);
  return { mock, ctx, voice, output: outputOf(voice) };
};

describe('createPercussionVoice — удар', () => {
  it('создаёт мембрану и шум, сходящиеся в выход', () => {
    const { mock, voice, output } = setup();
    voice.hit(0.8, 100);

    const membrane = nodesOfKind(mock, 'oscillator')[0];
    const noise = nodesOfKind(mock, 'bufferSource')[0];
    const filter = nodesOfKind(mock, 'biquad')[0];
    const gains = nodesOfKind(mock, 'gain').filter((node) => node.outputs.includes(output));
    const hitGain = gains[0];
    const noiseGain = gains[1];

    expect(membrane).toBeDefined();
    expect(noise?.buffer).not.toBeNull();
    expect(filter?.type).toBe('bandpass');
    expect(hitGain).toBeDefined();
    expect(noiseGain).toBeDefined();
    expect(membrane?.outputs).toContain(hitGain);
    expect(noise?.outputs).toContain(filter);
    expect(filter?.outputs).toContain(noiseGain);
  });

  it('огибающая начинается в момент удара и растёт до силы', () => {
    const { mock, voice, output } = setup();
    const at = 0.25;
    voice.hit(0.6, at * 1000);

    const hitGain = nodesOfKind(mock, 'gain').find((node) => node.outputs.includes(output));
    expect(hitGain).toBeDefined();
    if (hitGain === undefined) return;

    const calls = paramOf(hitGain, 'gain').calls;
    expect(calls[0]).toEqual({ method: 'setValueAtTime', value: 0, time: at });
    expect(calls[1]).toEqual({ method: 'linearRampToValueAtTime', value: 0.6, time: at + 0.002 });
    expect(calls[2]?.method).toBe('setTargetAtTime');
    expect(calls[2]?.value).toBe(0);
  });

  it('частота мембраны падает от старта к концу', () => {
    const { mock, voice } = setup();
    voice.hit(1, 500);

    const membrane = nodesOfKind(mock, 'oscillator')[0];
    expect(membrane).toBeDefined();
    if (membrane === undefined) return;

    const frequency = paramOf(membrane, 'frequency');
    expect(frequency.calls[0]).toEqual({ method: 'setValueAtTime', value: 180, time: 0.5 });
    expect(lastCall(frequency)?.method).toBe('setTargetAtTime');
    expect(lastCall(frequency)?.value).toBe(55);
  });

  it('удар в прошлом играется сейчас', () => {
    const { mock, voice } = setup();
    mock.currentTime = 1;
    voice.hit(0.5, -1000);

    const membrane = nodesOfKind(mock, 'oscillator')[0];
    expect(membrane?.startWhen).toBe(1);
  });

  it('удар без момента играется сейчас', () => {
    const { mock, voice } = setup();
    mock.currentTime = 0.7;
    voice.hit(0.5);

    const membrane = nodesOfKind(mock, 'oscillator')[0];
    expect(membrane?.startWhen).toBe(0.7);
  });

  it('нулевая и битая сила не создают узлов', () => {
    const { mock, voice } = setup();
    voice.hit(0, 100);
    voice.hit(Number.NaN, 100);
    voice.hit(-1, 100);

    expect(nodesOfKind(mock, 'oscillator')).toHaveLength(0);
    // Только выход перкуссии — усилителей удара нет.
    expect(nodesOfKind(mock, 'gain')).toHaveLength(1);
  });

  it('сила обрезается в 0…1', () => {
    const { mock, voice, output } = setup();
    voice.hit(2, 100);

    const hitGain = nodesOfKind(mock, 'gain').find((node) => node.outputs.includes(output));
    expect(hitGain).toBeDefined();
    if (hitGain === undefined) return;

    expect(paramOf(hitGain, 'gain').calls[1]?.value).toBe(1);
  });
});

describe('createPercussionVoice — остановка', () => {
  it('останавливает живые источники и разъединяет выход', () => {
    const { mock, voice, output } = setup();
    voice.hit(1, 100);
    voice.stop();

    const membrane = nodesOfKind(mock, 'oscillator')[0];
    const noise = nodesOfKind(mock, 'bufferSource')[0];
    expect(membrane?.stopped).toBe(true);
    expect(noise?.stopped).toBe(true);
    expect(output.connections).toHaveLength(0);
  });
});
