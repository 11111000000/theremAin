import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  computeCentroidHz,
  computeHighFreqRatio,
  computeRms,
  FEATURE_FFT_SIZE,
  PITCH_FFT_SIZE,
  shouldSample,
  startMicCapture,
} from '~/infrastructure/audio/capture';

/** Частота дискретизации. */
const SAMPLE_RATE = 44100;
/** Размер окна анализатора. */
const FFT_SIZE = 2048;
/** Ширина одного бинка в Гц. */
const BIN_HZ = SAMPLE_RATE / FFT_SIZE;

/**
 * Спектр из пиков: уровень в дБ на заданной частоте.
 *
 * Остальные бины — «минус бесконечность», то есть тишина: так спектр
 * выглядит у анализатора, когда сигнала нет.
 */
const spectrumWithPeaks = (
  peaks: readonly { readonly hz: number; readonly db: number }[],
  binCount = FFT_SIZE / 2,
): Float32Array => {
  const data = new Float32Array(binCount).fill(Number.NEGATIVE_INFINITY);
  for (const peak of peaks) {
    const bin = Math.round(peak.hz / BIN_HZ);
    data[bin] = peak.db;
  }
  return data;
};

/**
 * Старый путь: байты `getByteFrequencyData`, прочитанные как амплитуда.
 *
 * Оставлен в тесте как эталон — он показывает, ЧТО именно было сломано.
 * Байты — это нормализованная позиция в шкале [minDecibels…maxDecibels]
 * (по умолчанию −100…−30 дБ), то есть 70 дБ, растянутые в 0…1. Как будто
 * −45 дБ и −5 дБ отличаются вдвое, хотя по энергии — в сто раз.
 */
const oldByteMagnitude = (db: number): number => {
  const minDb = -100;
  const maxDb = -30;
  const clamped = Math.min(Math.max(db, minDb), maxDb);
  return Math.round(((clamped - minDb) / (maxDb - minDb)) * 255) / 255;
};

/** Центроид старого (байтового) пути. */
const oldCentroidHz = (spectrumDb: Float32Array): number => {
  let weighted = 0;
  let total = 0;
  for (let i = 0; i < spectrumDb.length; i += 1) {
    const db = spectrumDb[i] ?? Number.NEGATIVE_INFINITY;
    if (!Number.isFinite(db)) continue;
    const magnitude = oldByteMagnitude(db);
    weighted += i * BIN_HZ * magnitude;
    total += magnitude;
  }
  return total <= 0 ? 0 : weighted / total;
};

/** Доля ВЧ старого (байтового) пути. */
const oldHighFreqRatio = (spectrumDb: Float32Array): number => {
  let high = 0;
  let total = 0;
  for (let i = 0; i < spectrumDb.length; i += 1) {
    const db = spectrumDb[i] ?? Number.NEGATIVE_INFINITY;
    if (!Number.isFinite(db)) continue;
    const magnitude = oldByteMagnitude(db);
    const energy = magnitude * magnitude;
    total += energy;
    if (i * BIN_HZ >= 4000) high += energy;
  }
  return total <= 0 ? 0 : high / total;
};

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
    const spectrum = new Float32Array(FFT_SIZE / 2).fill(Number.NEGATIVE_INFINITY);
    expect(computeCentroidHz(spectrum, SAMPLE_RATE, FFT_SIZE)).toBe(0);
  });

  it('центроид указывает на единственный пик спектра', () => {
    const spectrum = spectrumWithPeaks([{ hz: 100 * BIN_HZ, db: -5 }]);

    const centroid = computeCentroidHz(spectrum, SAMPLE_RATE, FFT_SIZE);
    expect(centroid).toBeGreaterThan(100 * BIN_HZ - 1);
    expect(centroid).toBeLessThan(100 * BIN_HZ + 1);
  });

  it('высокие частоты дают долю энергии около единицы', () => {
    // Бинки выше 4 кГц: 4000 / (44100 / 2048) ≈ 186.
    const spectrum = spectrumWithPeaks(
      Array.from({ length: 20 }, (_, i) => ({ hz: 200 * BIN_HZ + i * BIN_HZ, db: -5 })),
    );

    expect(computeHighFreqRatio(spectrum, SAMPLE_RATE, FFT_SIZE)).toBeGreaterThan(0.99);
  });

  it('низкие частоты дают долю энергии около нуля', () => {
    const spectrum = spectrumWithPeaks(
      Array.from({ length: 100 }, (_, i) => ({ hz: i * BIN_HZ, db: -5 })),
    );

    expect(computeHighFreqRatio(spectrum, SAMPLE_RATE, FFT_SIZE)).toBe(0);
  });

  it('вырожденные параметры не дают NaN', () => {
    const spectrum = spectrumWithPeaks([{ hz: 3 * BIN_HZ, db: -20 }]);
    expect(computeCentroidHz(spectrum, 0, FFT_SIZE)).toBe(0);
    expect(computeHighFreqRatio(spectrum, SAMPLE_RATE, 0)).toBe(0);
  });

  it('без браузера захват не стартует, а падает понятной ошибкой', async () => {
    // В Node нет ни AudioContext, ни getUserMedia — захват обязан честно
    // сказать об этом, а не тихо «слушать» пустоту.
    await expect(
      startMicCapture({ onLevel: () => {}, onPitch: () => {} }),
    ).rejects.toThrow();
  });
});

describe('capture — страховка частоты кадров', () => {
  it('первый кадр снимается всегда', () => {
    expect(shouldSample(null, 1000)).toBe(true);
  });

  it('кадры браузера не дублируются, пока не прошёл минимальный интервал', () => {
    // На 60-Гц экране кадры идут через 16.7 мс — страховка молчит.
    expect(shouldSample(1000, 1010)).toBe(false);
    expect(shouldSample(1000, 1025)).toBe(true);
  });

  it('после паузы страховка срабатывает сразу', () => {
    // Ровно то, что нужно в фоновой вкладке: кадров браузера нет.
    expect(shouldSample(1000, 1200)).toBe(true);
  });
});

describe('capture — спектр в линейных амплитудах', () => {
  /**
   * Разбор спектра руками
   * ----------------------
   * Спектр: громкий низ (−5 дБ, ~108 Гц) + тихий верх (−45 дБ, ~4 кГц).
   * При 44100 Гц и окне 2048 ширина бинка 21.533 Гц, поэтому низ попадает
   * в бин 5 (107.67 Гц), верх — в бин 186 (4005.18 Гц).
   *
   * Амплитуды (амплитуда = 10^(дБ/20)):
   *   низ  10^(−5/20)  = 0.56234
   *   верх 10^(−45/20) = 0.0056234
   *
   * Центроид (средневзвешенная по амплитудам частота):
   *   (107.67·0.56234 + 4005.18·0.0056234) / (0.56234 + 0.0056234)
   *   = (60.549 + 22.524) / 0.567965 = 146.3 Гц
   *
   * Доля ВЧ (по энергии, magnitude²):
   *   0.0056234² / (0.56234² + 0.0056234²)
   *   = 3.1623e-5 / 0.3162596 = 1.0e-4
   *
   * Старый байтовый путь давал:
   *   низ  → байт 255 (значение выше maxDecibels = −30 обрезается) → 1.0
   *   верх → байт 200 → 0.78431
   *   центроид = (107.67·1.0 + 4005.18·0.78431) / 1.78431 = 1821 Гц
   *   доля ВЧ = 0.78431² / (1 + 0.78431²) = 0.381
   *
   * То есть удар с такой «окраской» читался как snare вместо kick, а
   * признак «дыхание» показывал 0.38 вместо 0.0001.
   */
  const LOUD_LOW_DB = -5;
  const QUIET_HIGH_DB = -45;

  it('громкий низ тянет центроид вниз, а не тихий верх', () => {
    const spectrum = spectrumWithPeaks([
      { hz: 108, db: LOUD_LOW_DB },
      { hz: 4000, db: QUIET_HIGH_DB },
    ]);

    const centroid = computeCentroidHz(spectrum, SAMPLE_RATE, FFT_SIZE);
    expect(centroid).toBeGreaterThan(140);
    expect(centroid).toBeLessThan(152);
  });

  it('доля высокочастотной энергии ничтожна, а не 0.38', () => {
    const spectrum = spectrumWithPeaks([
      { hz: 108, db: LOUD_LOW_DB },
      { hz: 4000, db: QUIET_HIGH_DB },
    ]);

    const ratio = computeHighFreqRatio(spectrum, SAMPLE_RATE, FFT_SIZE);
    expect(ratio).toBeGreaterThan(5e-5);
    expect(ratio).toBeLessThan(2e-4);
  });

  it('старый байтовый путь на этом же спектре врал', () => {
    const spectrum = spectrumWithPeaks([
      { hz: 108, db: LOUD_LOW_DB },
      { hz: 4000, db: QUIET_HIGH_DB },
    ]);

    // Зафиксированные числа неверного пути: ~1821 Гц и ~0.381.
    expect(oldCentroidHz(spectrum)).toBeGreaterThan(1700);
    expect(oldHighFreqRatio(spectrum)).toBeGreaterThan(0.3);

    // Именно поэтому байтовый путь удалён: он тянул центроид в 12 раз выше
    // и завышал долю ВЧ в ~3800 раз.
    const centroid = computeCentroidHz(spectrum, SAMPLE_RATE, FFT_SIZE);
    const ratio = computeHighFreqRatio(spectrum, SAMPLE_RATE, FFT_SIZE);
    expect(oldCentroidHz(spectrum) / centroid).toBeGreaterThan(10);
    expect(oldHighFreqRatio(spectrum) / ratio).toBeGreaterThan(1000);
  });

  it('«пол» спектра (шум FFT) не тянет центроид вниз', () => {
    // Равномерный шум на 80 дБ ниже сигнала — это «пол» анализатора.
    const spectrum = spectrumWithPeaks([
      { hz: 108, db: LOUD_LOW_DB },
      { hz: 4000, db: QUIET_HIGH_DB },
    ]);
    for (let i = 0; i < spectrum.length; i += 1) {
      if (!Number.isFinite(spectrum[i] ?? Number.NaN)) spectrum[i] = -85;
    }

    const centroid = computeCentroidHz(spectrum, SAMPLE_RATE, FFT_SIZE);
    expect(centroid).toBeGreaterThan(140);
    expect(centroid).toBeLessThan(152);
  });
});

/**
 * Заготовка браузера для проверки разводки окон.
 *
 * Настоящего `AnalyserNode` в Node нет, а подменять его руками нужно именно
 * здесь: тест должен видеть, какое окно повесили на какой узел и какой буфер
 * ушёл в воркер. Всё остальное здесь — минимальное: контекст, источник,
 * воркер и кадр браузера.
 */

/**
 * Заготовка браузера для проверки разводки окон.
 *
 * Настоящего `AnalyserNode` в Node нет, а подменять его руками нужно именно
 * здесь: тест должен видеть, какое окно повесили на какой узел и какой буфер
 * ушёл в воркер. Всё остальное здесь — минимальное: контекст, источник,
 * воркер и кадр браузера.
 *
 * Заготовка повторяет и те свойства настоящего браузера, на которых держится
 * смысл проверок: чтение в отсоединённый буфер бросает (как в браузере),
 * переданный буфер отсоединяется, а `disconnect()` вообще виден.
 */

/** Анализатор-заготовка: считает, сколько и каких отсчётов с него прочитали. */
class FakeAnalyser {
  /** Хронология действий: кто что сделал раньше. */
  readonly events: string[];
  fftSize = 2048;
  /** Длины буферов, прочитанных из узла: time — временной, freq — спектр. */
  readonly timeReads: number[] = [];
  readonly frequencyReads: number[] = [];
  /** Отключён ли узел: `teardown` обязан гасить оба узла. */
  disconnected = false;
  /** Спектр, который отдаст узел: подкладывает тест. */
  spectrum: Float32Array | null = null;
  /** Временные данные, которые отдаст узел: подкладывает тест. */
  timeData: Float32Array | null = null;
  /** Сломать чтение спектра: чтобы проверить, что кадр переживает сбой. */
  failOnSpectrumRead = false;

  constructor(events: string[]) {
    this.events = events;
  }

  /** Как в браузере: половина окна. */
  get frequencyBinCount(): number {
    return this.fftSize / 2;
  }

  getFloatTimeDomainData(array: Float32Array): void {
    // В браузере запись в отсоединённый буфер бросает. Если приложение
    // отдало воркеру свой рабочий буфер, следующий кадр упал бы здесь.
    if (array.buffer.byteLength === 0) {
      throw new TypeError('запись в отсоединённый буфер');
    }
    this.timeReads.push(array.length);
    this.events.push(`time:${this.fftSize}`);
    if (this.timeData !== null) array.set(this.timeData.subarray(0, array.length));
  }

  getFloatFrequencyData(array: Float32Array): void {
    if (this.failOnSpectrumRead) throw new Error('анализатор недоступен');
    this.frequencyReads.push(array.length);
    this.events.push(`spectrum:${this.fftSize}`);
    if (this.spectrum !== null) array.set(this.spectrum.subarray(0, array.length));
  }

  disconnect(): void {
    this.disconnected = true;
  }
}

describe('capture — два анализатора: окно признаков и окно высоты', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /**
   * Поднять заготовку браузера и запустить захват.
   *
   * Возвращает всё, о чём хочется спросить потом: узлы, сообщения воркеру и
   * способ снять кадр (кадр браузера вызывается вручную, чтобы тест не ждал
   * реального `requestAnimationFrame`).
   */
  const startWithFakeBrowser = async (): Promise<{
    readonly analysers: FakeAnalyser[];
    readonly workerMessages: { readonly type: string; readonly payload: unknown }[];
    readonly levels: { readonly rms: number; readonly centroidHz: number; readonly highFreqRatio: number }[];
    readonly errors: string[];
    /** Хронология: кто что сделал раньше — «worker:sample» и «spectrum:2048». */
    readonly events: string[];
    readonly tick: () => void;
    readonly stop: () => void;
  }> => {
    const analysers: FakeAnalyser[] = [];
    const workerMessages: { readonly type: string; readonly payload: unknown }[] = [];
    const levels: { readonly rms: number; readonly centroidHz: number; readonly highFreqRatio: number }[] = [];
    const errors: string[] = [];
    const events: string[] = [];
    let frameCallback: (() => void) | null = null;

    class FakeAudioContext {
      state = 'running';
      sampleRate = 44100;
      currentTime = 0;
      createMediaStreamSource(): unknown {
        return { connect: (): void => {}, disconnect: (): void => {} };
      }
      createAnalyser(): unknown {
        const analyser = new FakeAnalyser(events);
        analysers.push(analyser);
        return analyser;
      }
      async resume(): Promise<void> {
        this.state = 'running';
      }
      async close(): Promise<void> {}
    }

    class FakeWorker {
      onmessage: ((event: MessageEvent) => void) | null = null;
      postMessage(message: unknown, transfer?: readonly ArrayBuffer[]): void {
        const type = (message as { readonly type: string }).type;
        events.push(`worker:${type}`);
        // Снимок сообщения: в браузере переданный буфер отсоединяется, и
        // смотреть на оригинал уже нельзя — тесту нужен его размер.
        const payload =
          message !== null && typeof message === 'object' && 'buffer' in message
            ? { ...message, buffer: new Float32Array((message as { readonly buffer: Float32Array }).buffer) }
            : message;
        workerMessages.push({ type, payload });
        if (transfer !== undefined && transfer.length > 0) {
          // Отсоединить буфер по-настоящему: иначе подмена не поймает
          // передачу рабочего буфера без копии.
          structuredClone(message, { transfer: [...transfer] });
        }
      }
      terminate(): void {}
    }

    vi.stubGlobal('AudioContext', FakeAudioContext);
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: async (): Promise<unknown> => ({
          getTracks: () => [{ stop: (): void => {} }],
        }),
      },
    });
    vi.stubGlobal('requestAnimationFrame', (callback: () => void): number => {
      frameCallback = callback;
      return 1;
    });
    vi.stubGlobal('cancelAnimationFrame', (): void => {});

    const handle = await startMicCapture({
      onLevel: (level) => {
        levels.push({
          rms: level.rms,
          centroidHz: level.centroidHz,
          highFreqRatio: level.highFreqRatio,
        });
      },
      onPitch: () => {},
      onError: (message) => {
        errors.push(message);
      },
    });

    return {
      analysers,
      workerMessages,
      levels,
      errors,
      events,
      tick: (): void => {
        frameCallback?.();
      },
      stop: handle.stop,
    };
  };

  it('окно признаков — 2048, окно высоты — 1024: это разные узлы', async () => {
    const { analysers, stop } = await startWithFakeBrowser();

    expect(analysers).toHaveLength(2);
    const sizes = analysers.map((a) => a.fftSize).sort((a, b) => a - b);
    expect(sizes).toEqual([PITCH_FFT_SIZE, FEATURE_FFT_SIZE]);
    expect(FEATURE_FFT_SIZE).toBe(2048);
    expect(PITCH_FFT_SIZE).toBe(1024);

    stop();
  });

  it('воркер настраивается на окно высоты, а не на окно признаков', async () => {
    const { workerMessages, stop } = await startWithFakeBrowser();

    const configure = workerMessages.find((m) => m.type === 'configure');
    expect(configure).toBeDefined();
    const payload = configure?.payload as { readonly fftSize: number };
    expect(payload.fftSize).toBe(PITCH_FFT_SIZE);

    stop();
  });

  it('в воркер уходит буфер окна высоты, а спектр читается с широкого узла', async () => {
    const { analysers, workerMessages, tick, stop } = await startWithFakeBrowser();

    tick();

    const sample = workerMessages.find((m) => m.type === 'sample');
    const payload = sample?.payload as { readonly buffer: Float32Array };
    expect(payload.buffer).toBeInstanceOf(Float32Array);
    expect(payload.buffer.length).toBe(PITCH_FFT_SIZE);

    // Узел высоты отдал ровно окно высоты, узел признаков — своё окно и
    // спектр по нему (frequencyBinCount = fftSize / 2).
    const pitchNode = analysers.find((a) => a.fftSize === PITCH_FFT_SIZE);
    const featureNode = analysers.find((a) => a.fftSize === FEATURE_FFT_SIZE);
    expect(pitchNode?.timeReads).toEqual([PITCH_FFT_SIZE]);
    expect(featureNode?.timeReads).toEqual([FEATURE_FFT_SIZE]);
    expect(featureNode?.frequencyReads).toEqual([FEATURE_FFT_SIZE / 2]);

    stop();
  });

  it('уровень удара считается по КОРОТКОМУ окну: короткий транзиент не размазывается', async () => {
    const { analysers, levels, tick, stop } = await startWithFakeBrowser();

    // Узлы отдают разные данные: короткий (окно высоты, 1024) — громче,
    // широкий (окно признаков, 2048) — тише. Если уровень считается по
    // широкому окну, щелчок теряет до трёх децибел и в шумной комнате
    // падает под порог удара; по короткому — остаётся резким взлётом.
    const pitchNode = analysers.find((a) => a.fftSize === PITCH_FFT_SIZE);
    const featureNode = analysers.find((a) => a.fftSize === FEATURE_FFT_SIZE);
    if (pitchNode !== undefined) {
      pitchNode.timeData = new Float32Array(PITCH_FFT_SIZE).fill(0.5);
    }
    if (featureNode !== undefined) {
      featureNode.timeData = new Float32Array(FEATURE_FFT_SIZE).fill(0.1);
    }

    tick();

    expect(levels).toHaveLength(1);
    // RMS окна высоты: 0.5 (широкое окно дало бы 0.1).
    expect(levels[0]?.rms).toBeCloseTo(0.5, 3);

    stop();
  });

  it('центроид и доля ВЧ считаются по окну 2048, а не по узлу высоты', async () => {
    const { analysers, levels, tick, stop } = await startWithFakeBrowser();

    // Пик в десятом бине: при окне 2048 это 10 · 21.53 Гц, при окне 1024 —
    // вдвое больше. Ошибка в размере окна сдвинула бы центроид вдвое.
    const featureNode = analysers.find((a) => a.fftSize === FEATURE_FFT_SIZE);
    const spectrum = new Float32Array(FEATURE_FFT_SIZE / 2).fill(-85);
    spectrum[10] = -5;
    if (featureNode !== undefined) featureNode.spectrum = spectrum;

    tick();

    expect(levels).toHaveLength(1);
    const centroid = levels[0]?.centroidHz ?? 0;
    expect(centroid).toBeGreaterThan(200);
    expect(centroid).toBeLessThan(230);

    stop();
  });

  it('буфер высоты уходит в воркер копией: рабочий буфер остаётся живым', async () => {
    const { tick, stop } = await startWithFakeBrowser();

    // Если бы в воркер ушёл сам рабочий буфер, браузер отсоединил бы его, и
    // следующий кадр упал бы на записи в отсоединённый буфер.
    expect(() => {
      tick();
      tick();
    }).not.toThrow();

    stop();
  });

  it('буфер высоты уходит в воркер ДО тяжёлого расчёта спектра', async () => {
    const { analysers, events, tick, stop } = await startWithFakeBrowser();

    const featureNode = analysers.find((a) => a.fftSize === FEATURE_FFT_SIZE);
    const original = featureNode?.getFloatFrequencyData.bind(featureNode as FakeAnalyser);
    expect(original).toBeDefined();
    if (featureNode !== undefined) {
      const spy = vi.spyOn(featureNode, 'getFloatFrequencyData');
      tick();
      const spectrumAt = events.indexOf('spectrum:2048');
      const dispatchAt = events.indexOf('worker:sample');
      expect(dispatchAt).toBeGreaterThanOrEqual(0);
      expect(spectrumAt).toBeGreaterThan(dispatchAt);
      spy.mockRestore();
    }

    stop();
  });

  it('остановка отключает оба узла', async () => {
    const { analysers, stop } = await startWithFakeBrowser();

    stop();

    expect(analysers).toHaveLength(2);
    for (const analyser of analysers) expect(analyser.disconnected).toBe(true);
  });

  it('сбой одного кадра не роняет поток кадров', async () => {
    const { analysers, errors, levels, tick, stop } = await startWithFakeBrowser();

    const featureNode = analysers.find((a) => a.fftSize === FEATURE_FFT_SIZE);
    if (featureNode !== undefined) featureNode.failOnSpectrumRead = true;

    // Раньше исключение вылетало наружу и обрывало цепочку кадров: дальше не
    // шёл ни уровень, ни удар.
    expect(() => tick()).not.toThrow();
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('анализатор недоступен');

    // Сбой прошёл — поток кадров продолжается.
    if (featureNode !== undefined) featureNode.failOnSpectrumRead = false;
    tick();
    expect(levels).toHaveLength(1);

    stop();
  });
});
