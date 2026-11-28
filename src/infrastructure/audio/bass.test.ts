import { describe, expect, it } from 'vitest';

import { createBassVoice } from '~/infrastructure/audio/bass';
import {
  MockAudioContext,
  lastCall,
  nodesOfKind,
} from '~/infrastructure/audio/testing/audioGraphMock';
import type { MockAudioNode, MockAudioParam } from '~/infrastructure/audio/testing/audioGraphMock';

const paramOf = (node: MockAudioNode, name: string): MockAudioParam => {
  const param = node.params[name];
  if (param === undefined) throw new Error(`у узла ${node.kind} нет параметра ${name}`);
  return param;
};

const setup = () => {
  const mock = new MockAudioContext();
  const voice = createBassVoice(mock as unknown as AudioContext);
  return { mock, voice };
};

describe('createBassVoice — нота', () => {
  it('нота создаёт осциллятор, фильтр и огибающую', () => {
    const { mock, voice } = setup();
    voice.note(45, 400, 1000);

    const oscillator = nodesOfKind(mock, 'oscillator')[0];
    const filter = nodesOfKind(mock, 'biquad')[0];
    expect(oscillator).toBeDefined();
    expect(filter?.type).toBe('lowpass');
    expect(oscillator?.started).toBe(true);
    // Нота звучит с 1.0 с (переданный момент) и гаснет через 0.4 с + хвост.
    expect(oscillator?.stopWhen).toBeCloseTo(1.0 + 0.4 + 0.3, 6);
  });

  it('частота пили скользит к ноте (A2 = 110 Гц)', () => {
    const { mock, voice } = setup();
    voice.note(45, 400, 1000);

    const oscillator = nodesOfKind(mock, 'oscillator')[0];
    expect(oscillator).toBeDefined();
    if (oscillator === undefined) return;
    const frequency = paramOf(oscillator, 'frequency');
    expect(frequency.calls[0]?.value).toBeCloseTo(110 * 1.01, 3);
    expect(lastCall(frequency)?.value).toBeCloseTo(110, 6);
  });

  it('огибающая: атака от нуля, затем затухание', () => {
    const { mock, voice } = setup();
    voice.note(45, 400, 1000);

    // Усилитель ноты — тот, в который входит фильтр (выход голоса тоже
    // усилитель, но он никуда не входит).
    const filter = nodesOfKind(mock, 'biquad')[0];
    const gain = filter?.outputs[0] as MockAudioNode | undefined;
    expect(gain).toBeDefined();
    if (gain === undefined) return;
    const calls = paramOf(gain, 'gain').calls;
    expect(calls[0]?.method).toBe('setValueAtTime');
    expect(calls[1]?.method).toBe('linearRampToValueAtTime');
  });

  it('битые аргументы — тишина, узлов не создаётся', () => {
    const { mock, voice } = setup();
    voice.note(Number.NaN, 400, 0);
    voice.note(45, 0, 0);
    expect(nodesOfKind(mock, 'oscillator')).toHaveLength(0);
  });

  it('stop останавливает живые источники и разъединяет выход', () => {
    const { mock, voice } = setup();
    voice.note(45, 400, 0);
    const output = voice.output as unknown as MockAudioNode;
    voice.stop();

    expect(nodesOfKind(mock, 'oscillator')[0]?.stopped).toBe(true);
    expect(output.connections).toHaveLength(0);
  });
});
