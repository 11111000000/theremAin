import { describe, expect, it } from 'vitest';

import {
  DEFAULT_CLARITY_THRESHOLD,
  PITCH_FALLBACK_FFT_SIZE,
  handlePitchRequest,
  initialPitchState,
} from '~/infrastructure/audio/pitchCore';
import type { PitchRequest, PitchResponse } from '~/infrastructure/audio/pitchCore';

/** Частота синтетического сигнала. */
const TONE_HZ = 440;
/** Частота дискретизации. */
const SAMPLE_RATE = 44100;

/**
 * Синтетический синус нужной длины.
 *
 * Тесты не должны зависеть от микрофона: сигнал собирается руками, а
 * «запись» не воспроизводится из-за разных устройств и комнат.
 */
const sine = (hz: number, sampleRate: number, length: number, amplitude = 1): Float32Array => {
  const buffer = new Float32Array(length);
  for (let i = 0; i < length; i += 1) {
    buffer[i] = amplitude * Math.sin((2 * Math.PI * hz * i) / sampleRate);
  }
  return buffer;
};

/**
 * Детерминированный шум.
 *
 * Нужен, чтобы проверить гейт clarity: у чистого тона уверенность MPM
 * близка к единице, и «занизить порог» на нём нельзя — шум срывает
 * уверенность гарантированно. Генератор линейный, поэтому тест не «мигает».
 */
const noise = (length: number): Float32Array => {
  const buffer = new Float32Array(length);
  let seed = 12345;
  for (let i = 0; i < length; i += 1) {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    buffer[i] = (seed / 2147483648) * 2 - 1;
  }
  return buffer;
};

/** Собрать ответы в массив — тест проверяет, что именно ушло наружу. */
const collector = (): { readonly replies: PitchResponse[]; readonly deps: { reply: (m: PitchResponse) => void } } => {
  const replies: PitchResponse[] = [];
  return { replies, deps: { reply: (message: PitchResponse): void => { replies.push(message); } } };
};

describe('pitchCore — протокол детекции высоты', () => {
  it('определяет высоту синтетического тона', () => {
    const { replies, deps } = collector();
    const state = initialPitchState();

    handlePitchRequest(
      { type: 'configure', fftSize: PITCH_FALLBACK_FFT_SIZE, sampleRate: SAMPLE_RATE, clarityThreshold: 0.8 },
      deps,
      state,
    );
    handlePitchRequest(
      {
        type: 'sample',
        buffer: sine(TONE_HZ, SAMPLE_RATE, PITCH_FALLBACK_FFT_SIZE),
        sampleRate: SAMPLE_RATE,
        timestampMs: 1234,
      },
      deps,
      state,
    );

    expect(replies).toHaveLength(1);
    const frame = replies[0];
    expect(frame?.type).toBe('frame');
    if (frame?.type !== 'frame') throw new Error('ожидался кадр высоты');
    expect(frame.hz).not.toBeNull();
    expect(frame.hz ?? 0).toBeGreaterThan(TONE_HZ - 5);
    expect(frame.hz ?? 0).toBeLessThan(TONE_HZ + 5);
    expect(frame.clarity).toBeGreaterThan(0.8);
    // Время в ответе — сценарное, оно пришло из запроса.
    expect(frame.timestampMs).toBe(1234);
  });

  it('тишине не назначает высоту', () => {
    const { replies, deps } = collector();
    const state = initialPitchState();

    handlePitchRequest(
      { type: 'configure', fftSize: PITCH_FALLBACK_FFT_SIZE, sampleRate: SAMPLE_RATE, clarityThreshold: 0.8 },
      deps,
      state,
    );
    handlePitchRequest(
      {
        type: 'sample',
        buffer: new Float32Array(PITCH_FALLBACK_FFT_SIZE),
        sampleRate: SAMPLE_RATE,
        timestampMs: 10,
      },
      deps,
      state,
    );

    const frame = replies[0];
    if (frame?.type !== 'frame') throw new Error('ожидался кадр высоты');
    expect(frame.hz).toBeNull();
    expect(frame.rms).toBe(0);
  });

  it('считает RMS сигнала', () => {
    const { replies, deps } = collector();
    const state = initialPitchState();

    handlePitchRequest(
      {
        type: 'sample',
        buffer: sine(TONE_HZ, SAMPLE_RATE, PITCH_FALLBACK_FFT_SIZE, 0.5),
        sampleRate: SAMPLE_RATE,
        timestampMs: 0,
      },
      deps,
      state,
    );

    const frame = replies[0];
    if (frame?.type !== 'frame') throw new Error('ожидался кадр высоты');
    // RMS синуса амплитудой 0.5 — 0.5 / √2.
    expect(frame.rms).toBeGreaterThan(0.34);
    expect(frame.rms).toBeLessThan(0.36);
  });

  it('работает без configure — детектор создаётся по первому кадру', () => {
    const { replies, deps } = collector();

    handlePitchRequest(
      {
        type: 'sample',
        buffer: sine(TONE_HZ, SAMPLE_RATE, PITCH_FALLBACK_FFT_SIZE),
        sampleRate: SAMPLE_RATE,
        timestampMs: 5,
      },
      deps,
    );

    const frame = replies[0];
    if (frame?.type !== 'frame') throw new Error('ожидался кадр высоты');
    expect(frame.hz).not.toBeNull();
  });

  it('порог clarity отсекает сомнительные кадры', () => {
    const { replies, deps } = collector();
    const state = initialPitchState();

    handlePitchRequest(
      { type: 'configure', fftSize: PITCH_FALLBACK_FFT_SIZE, sampleRate: SAMPLE_RATE, clarityThreshold: 0.9 },
      deps,
      state,
    );
    handlePitchRequest(
      {
        type: 'sample',
        buffer: noise(PITCH_FALLBACK_FFT_SIZE),
        sampleRate: SAMPLE_RATE,
        timestampMs: 7,
      },
      deps,
      state,
    );

    const frame = replies[0];
    if (frame?.type !== 'frame') throw new Error('ожидался кадр высоты');
    expect(frame.hz).toBeNull();
  });

  it('не падает, а объясняет ошибку на неверном пороге clarity', () => {
    const { replies, deps } = collector();

    handlePitchRequest(
      { type: 'configure', fftSize: PITCH_FALLBACK_FFT_SIZE, sampleRate: SAMPLE_RATE, clarityThreshold: 5 },
      deps,
    );

    expect(replies).toHaveLength(1);
    const message = replies[0];
    if (message?.type !== 'error') throw new Error('ожидалась ошибка протокола');
    expect(message.message).toContain('clarityThreshold');
  });

  it('не падает на неверном размере кадра и частоте дискретизации', () => {
    const { replies, deps } = collector();

    handlePitchRequest(
      { type: 'configure', fftSize: 4, sampleRate: SAMPLE_RATE, clarityThreshold: DEFAULT_CLARITY_THRESHOLD },
      deps,
    );
    handlePitchRequest(
      { type: 'configure', fftSize: PITCH_FALLBACK_FFT_SIZE, sampleRate: 0, clarityThreshold: 0.9 },
      deps,
    );

    expect(replies).toHaveLength(2);
    expect(replies.every((r) => r.type === 'error')).toBe(true);
  });

  it('сообщает об ошибке протокола вместо исключения', () => {
    const { replies, deps } = collector();

    handlePitchRequest({ type: 'sample', buffer: 'не буфер' } as unknown as PitchRequest, deps);

    const message = replies[0];
    if (message?.type !== 'error') throw new Error('ожидалась ошибка протокола');
    expect(message.message).toContain('Float32Array');
  });

  it('не падает на пустом буфере', () => {
    const { replies, deps } = collector();

    handlePitchRequest(
      {
        type: 'sample',
        buffer: new Float32Array(0),
        sampleRate: SAMPLE_RATE,
        timestampMs: 0,
      },
      deps,
    );

    const message = replies[0];
    if (message?.type !== 'error') throw new Error('ожидалась ошибка протокола');
    expect(message.message).toContain('пустой');
  });

  it('переживает бросок в ответе — воркер не должен падать', () => {
    const state = initialPitchState();
    const deps = {
      reply: (): void => {
        throw new Error('канал ответа закрыт');
      },
    };

    expect(() => {
      handlePitchRequest(
        {
          type: 'sample',
          buffer: sine(TONE_HZ, SAMPLE_RATE, PITCH_FALLBACK_FFT_SIZE),
          sampleRate: SAMPLE_RATE,
          timestampMs: 0,
        },
        deps,
        state,
      );
    }).not.toThrow();
  });

  it('считает обработанные кадры', () => {
    const { deps } = collector();
    const state = initialPitchState();

    handlePitchRequest(
      {
        type: 'sample',
        buffer: sine(TONE_HZ, SAMPLE_RATE, PITCH_FALLBACK_FFT_SIZE),
        sampleRate: SAMPLE_RATE,
        timestampMs: 0,
      },
      deps,
      state,
    );

    expect(state.framesProcessed).toBe(1);
  });
});
