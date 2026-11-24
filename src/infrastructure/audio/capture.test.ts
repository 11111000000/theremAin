import { describe, expect, it } from 'vitest';

import {
  computeCentroidHz,
  computeHighFreqRatio,
  computeRms,
  startMicCapture,
} from '~/infrastructure/audio/capture';

/** Частота дискретизации. */
const SAMPLE_RATE = 44100;
/** Размер окна анализатора. */
const FFT_SIZE = 2048;
/** Ширина одного бинка в Гц. */
const BIN_HZ = SAMPLE_RATE / FFT_SIZE;

describe('capture — измерения кадра', () => {
  it('RMS тишины равен нулю', () => {
    expect(computeRms(new Float32Array(FFT_SIZE))).toBe(0);
  });

  it('RMS синуса равен амплитуде, делённой на √2', () => {
    const buffer = new Float32Array(FFT_SIZE);
    for (let i = 0; i < FFT_SIZE; i += 1) {
      buffer[i] = Math.sin((2 * Math.PI * 440 * i) / SAMPLE_RATE);
    }
    const rms = computeRms(buffer);
    expect(rms).toBeGreaterThan(0.7);
    expect(rms).toBeLessThan(0.71);
  });

  it('пустой буфер не даёт NaN', () => {
    expect(computeRms(new Float32Array(0))).toBe(0);
  });

  it('центроид пустого спектра равен нулю', () => {
    expect(computeCentroidHz(new Uint8Array(FFT_SIZE / 2), SAMPLE_RATE, FFT_SIZE)).toBe(0);
  });

  it('центроид указывает на единственный пик спектра', () => {
    const spectrum = new Uint8Array(FFT_SIZE / 2);
    const peakBin = 100;
    spectrum[peakBin] = 200;

    const centroid = computeCentroidHz(spectrum, SAMPLE_RATE, FFT_SIZE);
    expect(centroid).toBeGreaterThan(peakBin * BIN_HZ - 1);
    expect(centroid).toBeLessThan(peakBin * BIN_HZ + 1);
  });

  it('высокие частоты дают долю энергии около единицы', () => {
    const spectrum = new Uint8Array(FFT_SIZE / 2);
    // Бинки выше 4 кГц: 4000 / (44100 / 2048) ≈ 186.
    for (let i = 200; i < spectrum.length; i += 1) {
      spectrum[i] = 200;
    }

    expect(computeHighFreqRatio(spectrum, SAMPLE_RATE, FFT_SIZE)).toBeGreaterThan(0.99);
  });

  it('низкие частоты дают долю энергии около нуля', () => {
    const spectrum = new Uint8Array(FFT_SIZE / 2);
    for (let i = 0; i < 100; i += 1) {
      spectrum[i] = 200;
    }

    expect(computeHighFreqRatio(spectrum, SAMPLE_RATE, FFT_SIZE)).toBe(0);
  });

  it('вырожденные параметры не дают NaN', () => {
    const spectrum = new Uint8Array(16);
    spectrum[3] = 100;
    expect(computeCentroidHz(spectrum, 0, FFT_SIZE)).toBe(0);
    expect(computeHighFreqRatio(spectrum, SAMPLE_RATE, 0)).toBe(0);
  });

  it('без браузера захват не стартует, а падает понятной ошибкой', async () => {
    // В Node нет ни AudioContext, ни getUserMedia — захват обязан честно
    // сказать об этом, а не тихо «слушать» пустоту.
    await expect(startMicCapture({ onSample: () => {} })).rejects.toThrow();
  });
});
