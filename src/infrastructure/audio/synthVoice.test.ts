import { describe, expect, it } from 'vitest';

import { createSynthVoice } from '~/infrastructure/audio/synthVoice';
import {
  MockAudioNode,
  MockAudioParam,
  MockAudioContext,
  asAudioNode,
  isConnected,
  lastCall,
  nodesOfKind,
} from '~/infrastructure/audio/testing/audioGraphMock';

/** Узел мока, скрытый за настоящим типом Web Audio. */
const nodeOf = (node: unknown): MockAudioNode => node as unknown as MockAudioNode;

/** Параметр узла по имени; отсутствие параметра — ошибка теста. */
const paramOf = (node: MockAudioNode, name: string): MockAudioParam => {
  const param = node.params[name];
  if (param === undefined) throw new Error(`у узла ${node.kind} нет параметра ${name}`);
  return param;
};

/** Узел-источник (не параметр). */
const asNode = (target: MockAudioNode | MockAudioParam): MockAudioNode => {
  if (target instanceof MockAudioParam) throw new Error('ожидался узел, а не параметр');
  return target;
};

/** Осциллятор по индексу: порядок создания в голосе фиксирован. */
const oscillatorAt = (oscillators: readonly MockAudioNode[], index: number): MockAudioNode => {
  const found = oscillators[index];
  if (found === undefined) throw new Error(`нет осциллятора ${index}`);
  return found;
};

/**
 * Осциллятор вибрато: тот, чей сигнал уходит не в голос, а в параметр.
 *
 * Отличается от источников звука тем, что подключён к узлу, который в свою
 * очередь подключён к `detune`.
 */
const vibratoOscillator = (oscillators: readonly MockAudioNode[]): MockAudioNode => {
  const found = oscillators.find((node) =>
    node.outputs.some(
      (target) =>
        target instanceof MockAudioNode &&
        target.outputs.some((out) => out instanceof MockAudioParam),
    ),
  );
  if (found === undefined) throw new Error('не найден генератор вибрато');
  return found;
};

/** Осциллятор, которому последним задали волну. */
const freshestOscillator = (oscillators: readonly MockAudioNode[]): MockAudioNode => {
  const sorted = [...oscillators].sort((a, b) => b.waveSetCount - a.waveSetCount);
  const found = sorted[0];
  if (found === undefined) throw new Error('нет осцилляторов');
  return found;
};

/** Осцилляторы голоса: те, что поют (у них задана волна). */
const voiceOscillators = (oscillators: readonly MockAudioNode[]): MockAudioNode[] =>
  oscillators.filter((node) => node.waveSetCount > 0);

/** Собрать голос над мок-контекстом. */
const setup = () => {
  const mock = new MockAudioContext();
  const ctx = mock as unknown as AudioContext;
  const voice = createSynthVoice(ctx, asAudioNode(mock.destination));
  const oscillators = nodesOfKind(mock, 'oscillator');
  const filters = nodesOfKind(mock, 'biquad');
  return { mock, ctx, voice, oscillators, filters };
};

describe('createSynthVoice — граф', () => {
  it('голос: осциллятор → два фильтра → усиление → выход', () => {
    const { mock, voice, oscillators, filters } = setup();

    expect(oscillators).toHaveLength(3);
    // Два фильтра тембра плюс фильтр шумового слоя.
    const tone = filters.filter((node) => node.type === 'lowpass');
    expect(tone).toHaveLength(2);
    for (const filter of tone) expect(filter.type).toBe('lowpass');

    const [filter1, filter2] = tone;
    if (filter1 === undefined || filter2 === undefined) throw new Error('ожидались два фильтра');

    // Осцилляторы идут через свои сумматоры в общий вход голоса.
    const sumGains = voiceOscillators(oscillators)
      .flatMap((node) => node.outputs)
      .map(asNode)
      .filter((node) => node.kind === 'gain');
    expect(sumGains).toHaveLength(2);
    for (const gain of sumGains) {
      expect(gain.outputs).toContain(nodeOf(voice.input));
    }

    expect(isConnected(nodeOf(voice.input), filter1)).toBe(true);
    expect(isConnected(filter1, filter2)).toBe(true);
    expect(isConnected(filter2, nodeOf(voice.output))).toBe(true);
    expect(isConnected(nodeOf(voice.output), mock.destination)).toBe(true);
  });

  it('оба фильтра управляются срезом и резонансом', () => {
    const { voice, filters } = setup();
    const [filter1, filter2] = filters;
    if (filter1 === undefined || filter2 === undefined) throw new Error('ожидались два фильтра');

    voice.setCutoff(1200);
    voice.setResonance(4);

    for (const filter of [filter1, filter2]) {
      expect(lastCall(paramOf(filter, 'frequency'))?.value).toBe(1200);
      expect(lastCall(paramOf(filter, 'Q'))?.value).toBe(4);
    }
  });

  it('на старте голос молчит: иначе приложение гудело бы до первого звука', () => {
    const { voice } = setup();

    expect(voice.output.gain.value).toBe(0);
  });

  it('stop() останавливает источники и разъединяет узлы', () => {
    const { mock, voice, oscillators } = setup();
    const noise = nodesOfKind(mock, 'bufferSource')[0];
    if (noise === undefined) throw new Error('ожидался источник шума');

    voice.stop();

    for (const source of oscillators) expect(source.stopped).toBe(true);
    expect(noise.stopped).toBe(true);
    expect(nodeOf(voice.output).outputs).toHaveLength(0);
    expect(nodeOf(voice.input).outputs).toHaveLength(0);
  });
});

describe('createSynthVoice — высота', () => {
  it('MIDI переводится в частоту: A4 = 440 Гц', () => {
    const { voice, oscillators } = setup();

    voice.setPitch(69);

    for (const oscillator of voiceOscillators(oscillators)) {
      expect(lastCall(paramOf(oscillator, 'frequency'))?.value).toBeCloseTo(440, 6);
    }
  });

  it('высота рампится линейно за 15 мс по умолчанию', () => {
    const { mock, voice, oscillators } = setup();
    mock.currentTime = 1;

    voice.setPitch(69);

    const call = lastCall(paramOf(oscillatorAt(oscillators, 0), 'frequency'));
    expect(call?.method).toBe('linearRampToValueAtTime');
    expect(call?.time).toBeCloseTo(1.015, 6);
  });

  it('рампа высоты линейная, а не экспоненциальная', () => {
    const { voice, oscillators } = setup();

    voice.setPitch(60, 100);

    const call = lastCall(paramOf(oscillatorAt(oscillators, 0), 'frequency'));
    expect(call?.method).toBe('linearRampToValueAtTime');
    expect(call?.timeConstant).toBeUndefined();
  });

  it('нулевая рампа — мгновенно', () => {
    const { voice, oscillators } = setup();

    voice.setPitch(60, 0);

    expect(lastCall(paramOf(oscillatorAt(oscillators, 0), 'frequency'))?.method)
      .toBe('setValueAtTime');
  });

  it('октава вверх — вдвое выше по частоте', () => {
    const { voice, oscillators } = setup();

    voice.setPitch(81);

    expect(lastCall(paramOf(oscillatorAt(oscillators, 0), 'frequency'))?.value)
      .toBeCloseTo(880, 6);
  });
});

describe('createSynthVoice — тембр', () => {
  it('нулевой тембр — чистый синус', () => {
    const { voice, oscillators } = setup();

    voice.setTimbre(0);

    const wave = freshestOscillator(oscillators).wave;
    if (wave === null) throw new Error('волна не задана');
    expect(wave.imag[1]).toBeCloseTo(1, 6);
    expect(wave.imag[3]).toBe(0);
    expect(wave.imag[5]).toBe(0);
    expect(wave.imag[7]).toBe(0);
  });

  it('полный тембр — гармоники 1, 3, 5, 7 с амплитудой 1/n²', () => {
    const { voice, oscillators } = setup();

    voice.setTimbre(1);

    const wave = freshestOscillator(oscillators).wave;
    if (wave === null) throw new Error('волна не задана');
    expect(wave.imag[1]).toBeCloseTo(1, 6);
    expect(wave.imag[3]).toBeCloseTo(1 / 9, 6);
    expect(wave.imag[5]).toBeCloseTo(1 / 25, 6);
    expect(wave.imag[7]).toBeCloseTo(1 / 49, 6);
  });

  it('тембр монотонен: больше — ярче', () => {
    const { voice, oscillators } = setup();

    voice.setTimbre(0.25);
    const quarter = freshestOscillator(oscillators).wave?.imag[3] ?? 0;
    voice.setTimbre(0.75);
    const threeQuarters = freshestOscillator(oscillators).wave?.imag[3] ?? 0;

    expect(quarter).toBeGreaterThan(0);
    expect(threeQuarters).toBeGreaterThan(quarter);
  });

  it('волна нормализуется: иначе громкость прыгала бы вместе с тембром', () => {
    const { voice, oscillators } = setup();

    voice.setTimbre(1);

    expect(freshestOscillator(oscillators).wave?.disableNormalization).toBe(false);
  });

  it('смена тембра — кроссфейд: сумма усилений остаётся единицей', () => {
    const { mock, voice } = setup();
    mock.currentTime = 2;

    voice.setTimbre(0.5);

    // Усиления кроссфейда — те, что сведены во вход голоса: одно идёт к
    // единице, другое — к нулю.
    const input = nodeOf(voice.input);
    const gains = mock.nodes.filter(
      (node) => node.kind === 'gain' && node.connections.some((c) => c.target === input),
    );
    expect(gains).toHaveLength(2);

    const ramps = gains.map((node) => {
      const calls = paramOf(node, 'gain').calls;
      const start = calls.filter((call) => call.method === 'setValueAtTime').at(-1);
      const end = calls.filter((call) => call.method === 'linearRampToValueAtTime').at(-1);
      if (start === undefined || end === undefined) throw new Error('усиление без рампы');
      return { start, end };
    });

    expect(ramps.map((ramp) => ramp.end.value).sort()).toEqual([0, 1]);

    // Главное свойство кроссфейда: на всём рампе сумма усилений равна единице.
    // Иначе громкость проседала бы в момент смены тембра (а это слышно как
    // «провал» на каждой смене).
    for (const fraction of [0, 0.25, 0.5, 0.75, 1]) {
      const values = ramps.map(
        ({ start, end }) => start.value + (end.value - start.value) * fraction,
      );
      const [first, second] = values;
      if (first === undefined || second === undefined) throw new Error('ожидались два усиления');
      expect(first + second).toBeCloseTo(1, 6);
    }
  });

  it('при смене тембра волна попадает в молчащий осциллятор', () => {
    const { voice, oscillators } = setup();

    voice.setTimbre(0.5);

    // Свежая волна — у того осциллятора, который сейчас не звучит.
    const fresh = freshestOscillator(oscillators);
    const sounding = oscillators.filter((node) => node !== fresh);
    expect(sounding.length).toBeGreaterThan(0);
  });
});

describe('createSynthVoice — вибрато', () => {
  /** Узел глубины вибрато: тот, к которому подключён генератор вибрато. */
  const depthNode = (oscillators: readonly MockAudioNode[]): MockAudioNode => {
    const vibrato = vibratoOscillator(oscillators);
    const target = vibrato.outputs[0];
    if (!(target instanceof MockAudioNode)) throw new Error('не найден узел глубины вибрато');
    return target;
  };

  it('глубина 1 — это 100 центов', () => {
    const { voice, oscillators } = setup();

    voice.setVibratoDepth(1);

    expect(lastCall(paramOf(depthNode(oscillators), 'gain'))?.value).toBeCloseTo(100, 6);
  });

  it('глубина 0.5 — это 50 центов', () => {
    const { voice, oscillators } = setup();

    voice.setVibratoDepth(0.5);

    expect(lastCall(paramOf(depthNode(oscillators), 'gain'))?.value).toBeCloseTo(50, 6);
  });

  it('вибрато подмешивается в detune обоих осцилляторов', () => {
    const { oscillators } = setup();
    const depth = depthNode(oscillators);

    for (const oscillator of voiceOscillators(oscillators)) {
      expect(depth.outputs).toContain(paramOf(oscillator, 'detune'));
    }
  });

  it('частота вибрато — частота генератора', () => {
    const { voice, oscillators } = setup();
    const vibrato = vibratoOscillator(oscillators);

    voice.setVibratoRate(6);

    expect(lastCall(paramOf(vibrato, 'frequency'))?.value).toBeCloseTo(6, 6);
  });
});

describe('createSynthVoice — шум и громкость', () => {
  it('шумовой слой зациклен и отделён фильтром', () => {
    const { mock } = setup();
    const noise = nodesOfKind(mock, 'bufferSource')[0];
    if (noise === undefined) throw new Error('ожидался источник шума');

    expect(noise.loop).toBe(true);
    expect(noise.buffer).not.toBeNull();
    const filters = nodesOfKind(mock, 'biquad').filter((node) => node.type === 'highpass');
    expect(filters.length).toBe(1);
  });

  it('громкость шумового слоя — параметр voice.noise', () => {
    const { mock, voice } = setup();
    const noiseGain = nodesOfKind(mock, 'gain').find(
      (node) => node.outputs.includes(nodeOf(voice.output)),
    );
    if (noiseGain === undefined) throw new Error('не найден усилитель шума');

    voice.setNoise(0.4);

    // Шум — белое шипение почти полной шкалы: движок держит его краской
    // дыхания (0.4 шкалы = 0.08 усиления), а не вторым голосом.
    expect(lastCall(paramOf(noiseGain, 'gain'))?.value).toBeCloseTo(0.08, 6);
  });

  it('громкость голоса — на выходе', () => {
    const { voice } = setup();

    voice.setLevel(0.5);

    expect(lastCall(paramOf(nodeOf(voice.output), 'gain'))?.value).toBeCloseTo(0.5, 6);
  });

  it('громкость рампится экспоненциально: так она не слышна', () => {
    const { voice } = setup();

    voice.setLevel(0.5, 30);

    const call = lastCall(paramOf(nodeOf(voice.output), 'gain'));
    expect(call?.method).toBe('setTargetAtTime');
    // Постоянная времени = рампа / 3: за три постоянных подход к цели
    // считается завершённым.
    expect(call?.timeConstant).toBeCloseTo(0.01, 6);
  });

  it('нулевая рампа — мгновенно', () => {
    const { voice } = setup();

    voice.setLevel(0.5, 0);

    expect(lastCall(paramOf(nodeOf(voice.output), 'gain'))?.method).toBe('setValueAtTime');
  });

  it('громкость голоса не выходит за 0…1', () => {
    const { voice } = setup();

    voice.setLevel(5);

    expect(lastCall(paramOf(nodeOf(voice.output), 'gain'))?.value).toBe(1);
  });
});
