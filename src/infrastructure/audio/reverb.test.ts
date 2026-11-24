import { describe, expect, it } from 'vitest';

import { createImpulseResponse } from '~/infrastructure/audio/reverb';
import { MockAudioContext } from '~/infrastructure/audio/testing/audioGraphMock';

/** Частота дискретизации тестового контекста. */
const SAMPLE_RATE = 44100;

/** Контекст для синтеза импульса. */
const context = new MockAudioContext({ sampleRate: SAMPLE_RATE }) as unknown as AudioContext;

/**
 * Громкость отрезка буфера.
 *
 * Импульс — это шум, поэтому «затухание» измеряется не по отдельным
 * сэмплам (они случайны), а по громкости кусков: хвост должен быть тише
 * начала в разы.
 */
const rms = (data: Float32Array, from: number, to: number): number => {
  let sum = 0;
  let count = 0;
  for (let i = from; i < to; i += 1) {
    const sample = data[i] ?? 0;
    sum += sample * sample;
    count += 1;
  }
  return count > 0 ? Math.sqrt(sum / count) : 0;
};

/** Громкость начала и хвоста импульса. */
const headAndTail = (data: Float32Array): { readonly head: number; readonly tail: number } => {
  const tenth = Math.floor(data.length / 10);
  return {
    head: rms(data, 0, tenth),
    tail: rms(data, data.length - tenth, data.length),
  };
};

describe('createImpulseResponse — форма импульса', () => {
  it('по умолчанию длится 1.6 с', () => {
    const impulse = createImpulseResponse(context);

    expect(impulse.length).toBe(Math.round(SAMPLE_RATE * 1.6));
    expect(impulse.sampleRate).toBe(SAMPLE_RATE);
    expect(impulse.duration).toBeCloseTo(1.6, 6);
  });

  it('длину и частоту дискретизации берёт у контекста', () => {
    const other = new MockAudioContext({ sampleRate: 22050 }) as unknown as AudioContext;
    const impulse = createImpulseResponse(other, 0.5);

    expect(impulse.length).toBe(11025);
    expect(impulse.sampleRate).toBe(22050);
  });

  it('реверб шире источника: два канала', () => {
    const impulse = createImpulseResponse(context);

    expect(impulse.numberOfChannels).toBe(2);
  });

  it('импульс не пустой: в начале есть энергия', () => {
    const impulse = createImpulseResponse(context);
    const { head } = headAndTail(impulse.getChannelData(0));

    expect(head).toBeGreaterThan(0);
  });

  it('каналы независимы: одинаковые звучали бы как «призрак» посередине', () => {
    const impulse = createImpulseResponse(context);
    const left = impulse.getChannelData(0);
    const right = impulse.getChannelData(1);

    let equal = 0;
    for (let i = 0; i < left.length; i += 1) {
      if (left[i] === right[i]) equal += 1;
    }
    expect(equal).toBeLessThan(left.length / 10);
  });
});

describe('createImpulseResponse — затухание', () => {
  it('хвост заметно тише начала', () => {
    const impulse = createImpulseResponse(context, 1.6, 3);
    const { head, tail } = headAndTail(impulse.getChannelData(0));

    // При decay = 3 хвост — около 7 % от начала по громкости; затухание
    // должно быть сильнее, чем «чуть тише».
    expect(tail).toBeLessThan(head * 0.1);
  });

  it('больший показатель затухания даёт более короткий хвост', () => {
    const soft = createImpulseResponse(context, 1.6, 3);
    const hard = createImpulseResponse(context, 1.6, 6);

    const softTail = headAndTail(soft.getChannelData(0)).tail;
    const hardTail = headAndTail(hard.getChannelData(0)).tail;

    expect(hardTail).toBeLessThan(softTail);
  });

  it('затухание идёт от начала к концу, а не наоборот', () => {
    const impulse = createImpulseResponse(context, 1.6, 3);
    const data = impulse.getChannelData(0);
    const { head, tail } = headAndTail(data);

    expect(head).toBeGreaterThan(tail);
  });
});
