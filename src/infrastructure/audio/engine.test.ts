import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createAudioEngine } from '~/infrastructure/audio/engine';
import {
  MockAudioContext,
  fedFrom,
  feedingInto,
  lastCall,
  nodesOfKind,
} from '~/infrastructure/audio/testing/audioGraphMock';
import type { MockAudioNode } from '~/infrastructure/audio/testing/audioGraphMock';

/** Параметр узла по имени; отсутствие параметра — ошибка теста. */
const paramOf = (node: MockAudioNode, name: string) => {
  const param = node.params[name];
  if (param === undefined) throw new Error(`у узла ${node.kind} нет параметра ${name}`);
  return param;
};

/** Узлы, в которые уходит сигнал данного. */
const fed = (node: MockAudioNode): MockAudioNode[] => fedFrom(node);

/** Узлы, которые подключены к данному. */
const feeding = (mock: MockAudioContext, target: MockAudioNode): MockAudioNode[] =>
  feedingInto(mock, target);

/** Единственный узел данного вида; отсутствие — ошибка теста. */
const only = (mock: MockAudioContext, kind: string): MockAudioNode => {
  const found = nodesOfKind(mock, kind)[0];
  if (found === undefined) throw new Error(`не найден узел ${kind}`);
  return found;
};

type Globals = { AudioContext?: typeof AudioContext };
const globals = globalThis as unknown as Globals;

/** Контексты, созданные движком за тест. */
let created: MockAudioContext[] = [];

/** Подмена конструктора AudioContext на мок. */
const stubAudioContext = (): typeof AudioContext => {
  const ctor = function (
    this: unknown,
    options?: { readonly latencyHint?: AudioContextLatencyCategory },
  ) {
    const instance = new MockAudioContext({
      ...(options?.latencyHint === undefined ? {} : { latencyHint: options.latencyHint }),
    });
    created.push(instance);
    return instance;
  };
  return ctor as unknown as typeof AudioContext;
};

/** Узлы движка по именам: голос, микс и шина. */
const parts = (mock: MockAudioContext) => {
  const tone = nodesOfKind(mock, 'biquad').filter((node) => node.type === 'lowpass');
  const voiceOutput = fed(tone[1] ?? only(mock, 'gain'))[0];
  if (voiceOutput === undefined) throw new Error('не найден выход голоса');
  const voiceMix = fed(voiceOutput)[0];
  if (voiceMix === undefined) throw new Error('не найден микс голоса');
  const busInput = fed(voiceMix)[0];
  if (busInput === undefined) throw new Error('не найден вход шины');
  const oscillators = nodesOfKind(mock, 'oscillator');
  const vibrato = oscillators[2];
  if (vibrato === undefined) throw new Error('не найден генератор вибрато');
  const vibratoDepth = fed(vibrato)[0];
  if (vibratoDepth === undefined) throw new Error('не найден узел глубины вибрато');
  const noiseFilter = nodesOfKind(mock, 'biquad').find((node) => node.type === 'highpass');
  if (noiseFilter === undefined) throw new Error('не найден фильтр шума');
  const noiseGain = fed(noiseFilter)[0];
  if (noiseGain === undefined) throw new Error('не найден усилитель шума');
  const panner = only(mock, 'panner');
  const convolver = only(mock, 'convolver');
  const wet = fed(convolver)[0];
  if (wet === undefined) throw new Error('не найдена мокрая ветка');
  const delay = only(mock, 'delay');
  const feedback = feeding(mock, delay).find((node) => delay.outputs.includes(node));
  if (feedback === undefined) throw new Error('не найдена обратная связь');
  const negative = nodesOfKind(mock, 'gain').find((node) => paramOf(node, 'gain').value < 0);
  if (negative === undefined) throw new Error('не найден боковой канал');
  const sideSum = fed(negative)[0];
  if (sideSum === undefined) throw new Error('не найдена сумма бокового канала');
  const side = fed(sideSum)[0];
  if (side === undefined) throw new Error('не найден усилитель бокового канала');
  const dry = feeding(mock, panner).find((node) => {
    const sources = fed(node);
    return !sources.includes(delay) && !sources.includes(convolver);
  });
  if (dry === undefined) throw new Error('не найдена сухая ветка');
  return {
    tone,
    voiceOutput,
    voiceMix,
    busInput,
    oscillators,
    vibratoDepth,
    noiseGain,
    panner,
    wet,
    dry,
    delay,
    feedback,
    side,
  };
};

beforeEach(() => {
  created = [];
  globals.AudioContext = stubAudioContext();
});

afterEach(() => {
  delete globals.AudioContext;
});

describe('createAudioEngine — создание', () => {
  it('без звука в среде движок не создаётся, но и не падает', () => {
    delete globals.AudioContext;

    expect(createAudioEngine()).toBeNull();
  });

  it('движок создаёт контекст, голос и шину', () => {
    const engine = createAudioEngine();

    expect(engine).not.toBeNull();
    expect(created).toHaveLength(1);
    const mock = created[0];
    if (mock === undefined) throw new Error('контекст не создан');
    expect(nodesOfKind(mock, 'oscillator').length).toBeGreaterThan(0);
    expect(nodesOfKind(mock, 'panner')).toHaveLength(1);
  });

  it('контекст просит минимальную задержку: живой инструмент важнее батареи', () => {
    createAudioEngine();

    expect(created[0]?.latencyHint).toBe('interactive');
  });

  it('анализатор самопрослушивания доступен приложению', () => {
    const engine = createAudioEngine();

    expect(engine?.analyser).toBeDefined();
  });
});

describe('createAudioEngine — порт звука', () => {
  it('время порта — это звуковые часы в миллисекундах', () => {
    const engine = createAudioEngine();
    const mock = created[0];
    if (engine === null || mock === undefined) throw new Error('движок не создан');

    mock.currentTime = 2.5;

    expect(engine.port.nowMs()).toBe(2500);
    expect(engine.nowMs()).toBe(2500);
  });

  it('высота идёт в осциллятор: MIDI переводится в частоту', () => {
    const engine = createAudioEngine();
    const mock = created[0];
    if (engine === null || mock === undefined) throw new Error('движок не создан');

    engine.port.applyParam('voice.pitch', 69);

    const oscillator = parts(mock).oscillators[0];
    if (oscillator === undefined) throw new Error('нет осциллятора');
    expect(lastCall(paramOf(oscillator, 'frequency'))?.value).toBeCloseTo(440, 6);
  });

  it('рампа высоты берётся из банка: 15 мс', () => {
    const engine = createAudioEngine();
    const mock = created[0];
    if (engine === null || mock === undefined) throw new Error('движок не создан');
    mock.currentTime = 1;

    engine.port.applyParam('voice.pitch', 69);

    const oscillator = parts(mock).oscillators[0];
    if (oscillator === undefined) throw new Error('нет осциллятора');
    const call = lastCall(paramOf(oscillator, 'frequency'));
    expect(call?.method).toBe('linearRampToValueAtTime');
    expect(call?.time).toBeCloseTo(1.015, 6);
  });

  it('громкость голоса идёт в выход голоса', () => {
    const engine = createAudioEngine();
    const mock = created[0];
    if (engine === null || mock === undefined) throw new Error('движок не создан');

    engine.port.applyParam('voice.level', 0.6);

    expect(lastCall(paramOf(parts(mock).voiceOutput, 'gain'))?.value).toBeCloseTo(0.6, 6);
  });

  it('огибающая: рост уровня — атака, спад — релиз', () => {
    const engine = createAudioEngine();
    const mock = created[0];
    if (engine === null || mock === undefined) throw new Error('движок не создан');

    engine.port.applyParam('time.attack', 0.1);
    engine.port.applyParam('time.release', 1);
    engine.port.applyParam('voice.level', 0.6);
    const attack = lastCall(paramOf(parts(mock).voiceOutput, 'gain'));
    expect(attack?.timeConstant).toBeCloseTo(0.1 / 3, 6);

    engine.port.applyParam('voice.level', 0.2);
    const release = lastCall(paramOf(parts(mock).voiceOutput, 'gain'));
    expect(release?.timeConstant).toBeCloseTo(1 / 3, 6);
  });

  it('глайд высоты не короче рампы высоты', () => {
    const engine = createAudioEngine();
    const mock = created[0];
    if (engine === null || mock === undefined) throw new Error('движок не создан');

    engine.port.applyParam('voice.glide', 0.2);
    engine.port.applyParam('voice.pitch', 69);

    const oscillator = parts(mock).oscillators[0];
    if (oscillator === undefined) throw new Error('нет осциллятора');
    // 200 мс глайда: рампа частоты едет к ноте, а не прыгает.
    expect(lastCall(paramOf(oscillator, 'frequency'))?.time).toBeCloseTo(0.2, 6);
  });

  it('тембр меняет волну осциллятора', () => {
    const engine = createAudioEngine();
    const mock = created[0];
    if (engine === null || mock === undefined) throw new Error('движок не создан');

    engine.port.applyParam('voice.timbre', 0);

    // Новая волна попадает в тот осциллятор, который сейчас молчит.
    const fresh = [...parts(mock).oscillators].sort((a, b) => b.waveSetCount - a.waveSetCount)[0];
    expect(fresh?.wave?.imag[3]).toBe(0);
    expect(fresh?.wave?.imag[1]).toBeCloseTo(1, 6);
  });

  it('вибрато: глубина в центах и частота в герцах', () => {
    const engine = createAudioEngine();
    const mock = created[0];
    if (engine === null || mock === undefined) throw new Error('движок не создан');
    const voice = parts(mock);

    engine.port.applyParam('voice.vibratoDepth', 1);
    engine.port.applyParam('voice.vibratoRate', 5);

    expect(lastCall(paramOf(voice.vibratoDepth, 'gain'))?.value).toBeCloseTo(100, 6);
    expect(lastCall(paramOf(voice.vibratoDepth, 'gain'))?.method).toBe('setTargetAtTime');
  });

  it('шумовой слой: громкость шума', () => {
    const engine = createAudioEngine();
    const mock = created[0];
    if (engine === null || mock === undefined) throw new Error('движок не создан');

    engine.port.applyParam('voice.noise', 0.3);

    expect(lastCall(paramOf(parts(mock).noiseGain, 'gain'))?.value).toBeCloseTo(0.06, 6);
  });

  it('тембр: срез и резонанс идут в оба фильтра', () => {
    const engine = createAudioEngine();
    const mock = created[0];
    if (engine === null || mock === undefined) throw new Error('движок не создан');

    engine.port.applyParam('tone.cutoff', 1500);
    engine.port.applyParam('tone.resonance', 3);

    for (const filter of parts(mock).tone) {
      expect(lastCall(paramOf(filter, 'frequency'))?.value).toBe(1500);
      expect(lastCall(paramOf(filter, 'Q'))?.value).toBe(3);
    }
  });

  it('пространство: панорама, накал, ширина', () => {
    const engine = createAudioEngine();
    const mock = created[0];
    if (engine === null || mock === undefined) throw new Error('движок не создан');
    const bus = parts(mock);

    engine.port.applyParam('space.pan', -0.5);
    engine.port.applyParam('space.reverb', 0.3);
    engine.port.applyParam('space.width', 1);

    expect(lastCall(paramOf(bus.panner, 'pan'))?.value).toBeCloseTo(-0.5, 6);
    expect(lastCall(paramOf(bus.wet, 'gain'))?.value).toBeCloseTo(0.3, 6);
    expect(lastCall(paramOf(bus.dry, 'gain'))?.value).toBeCloseTo(0.7, 6);
    expect(lastCall(paramOf(bus.side, 'gain'))?.value).toBeCloseTo(2, 6);
  });

  it('задержка: время и обратная связь', () => {
    const engine = createAudioEngine();
    const mock = created[0];
    if (engine === null || mock === undefined) throw new Error('движок не создан');
    const bus = parts(mock);

    engine.port.applyParam('space.delayTime', 0.4);
    engine.port.applyParam('space.delayFeedback', 0.5);

    expect(lastCall(paramOf(bus.delay, 'delayTime'))?.value).toBeCloseTo(0.4, 6);
    expect(lastCall(paramOf(bus.feedback, 'gain'))?.value).toBeCloseTo(0.5, 6);
  });

  it('микс: уровень голоса', () => {
    const engine = createAudioEngine();
    const mock = created[0];
    if (engine === null || mock === undefined) throw new Error('движок не создан');

    engine.port.applyParam('mix.voice', 0.5);

    expect(lastCall(paramOf(parts(mock).voiceMix, 'gain'))?.value).toBeCloseTo(0.5, 6);
  });

  it('уровень баса крутится параметром mix.bass', () => {
    const engine = createAudioEngine();
    const mock = created[0];
    if (engine === null || mock === undefined) throw new Error('движок не создан');

    engine.port.applyParam('mix.bass', 0.3);

    const busInput = parts(mock).busInput;
    const mixes = feeding(mock, busInput);
    const bassMix = mixes.find((node) => (lastCall(paramOf(node, 'gain'))?.value ?? 0) === 0.3);
    expect(bassMix).toBeDefined();
  });

  it('неизвестный параметр не роняет движок', () => {
    const engine = createAudioEngine();

    expect(() => engine?.port.applyParam('voice.unknown', 1)).not.toThrow();
    expect(() => engine?.port.applyParam('', 1)).not.toThrow();
  });

  it('«не число» игнорируется: звук от этого не должен падать', () => {
    const engine = createAudioEngine();
    const mock = created[0];
    if (engine === null || mock === undefined) throw new Error('движок не создан');
    const oscillator = parts(mock).oscillators[0];
    if (oscillator === undefined) throw new Error('нет осциллятора');
    const param = paramOf(oscillator, 'frequency');
    const before = param.calls.length;

    engine.port.applyParam('voice.pitch', Number.NaN);

    expect(param.calls.length).toBe(before);
  });
});

describe('createAudioEngine — запуск и остановка', () => {
  it('resume() поднимает контекст и честно говорит об этом', async () => {
    const engine = createAudioEngine();
    const mock = created[0];
    if (engine === null || mock === undefined) throw new Error('движок не создан');
    mock.state = 'suspended';

    const running = await engine.resume();

    expect(running).toBe(true);
    expect(mock.state).toBe('running');
  });

  it('close() останавливает голос и закрывает контекст', () => {
    const engine = createAudioEngine();
    const mock = created[0];
    if (engine === null || mock === undefined) throw new Error('движок не создан');

    engine.close();

    expect(mock.closed).toBe(true);
    for (const oscillator of nodesOfKind(mock, 'oscillator')) {
      expect(oscillator.stopped).toBe(true);
    }
  });
});
