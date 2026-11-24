import { describe, expect, it } from 'vitest';

import { createMasterBus } from '~/infrastructure/audio/masterBus';
import {
  MockAudioNode,
  MockAudioContext,
  asAudioNode,
  fedFrom,
  feedingInto,
  isConnected,
  lastCall,
  nodesOfKind,
} from '~/infrastructure/audio/testing/audioGraphMock';

/** Узел мока, скрытый за настоящим типом Web Audio. */
const nodeOf = (node: unknown): MockAudioNode => node as unknown as MockAudioNode;

/** Параметр узла по имени; отсутствие параметра — ошибка теста. */
const paramOf = (node: MockAudioNode, name: string) => {
  const param = node.params[name];
  if (param === undefined) throw new Error(`у узла ${node.kind} нет параметра ${name}`);
  return param;
};

/** Узлы, подключённые к данному (то, кто в него подаёт сигнал). */
const feeding = (mock: MockAudioContext, target: MockAudioNode): MockAudioNode[] =>
  feedingInto(mock, target);

/** Узлы, в которые уходит сигнал данного. */
const fed = (node: MockAudioNode): MockAudioNode[] => fedFrom(node);

/** Единственный узел данного вида; отсутствие — ошибка теста. */
const only = (mock: MockAudioContext, kind: string): MockAudioNode => {
  const found = nodesOfKind(mock, kind)[0];
  if (found === undefined) throw new Error(`не найден узел ${kind}`);
  return found;
};

/** Собрать шину над мок-контекстом. */
const setup = () => {
  const mock = new MockAudioContext();
  const ctx = mock as unknown as AudioContext;
  const bus = createMasterBus(ctx, asAudioNode(mock.destination));
  return { mock, ctx, bus };
};

describe('createMasterBus — граф', () => {
  it('вход шины ведёт к мастер-усилению и дальше к трём веткам', () => {
    const { bus } = setup();
    const masterGain = fed(nodeOf(bus.input))[0];
    if (masterGain === undefined) throw new Error('нет мастер-усиления');

    const branches = fed(masterGain);
    // Сухая ветка, посыл на задержку и посыл на реверб.
    expect(branches).toHaveLength(3);
  });

  it('сухая ветка, задержка и реверб сходятся в панораме', () => {
    const { mock } = setup();
    const panner = only(mock, 'panner');

    const intoPanner = feeding(mock, panner);
    expect(intoPanner).toHaveLength(3);
  });

  it('задержка замыкается на себя через обратную связь', () => {
    const { mock } = setup();
    const delay = only(mock, 'delay');
    const feedback = feeding(mock, delay).find((node) => delay.outputs.includes(node));
    if (feedback === undefined) throw new Error('нет обратной связи');

    expect(isConnected(delay, feedback)).toBe(true);
    expect(isConnected(feedback, delay)).toBe(true);
  });

  it('реверб — свёртка с синтезированным импульсом', () => {
    const { mock } = setup();
    const convolver = only(mock, 'convolver');

    expect(convolver.buffer).not.toBeNull();
  });

  it('ширина: mid/side через splitter и merger', () => {
    const { mock, bus } = setup();
    const splitter = only(mock, 'splitter');
    const merger = only(mock, 'merger');
    const panner = only(mock, 'panner');

    expect(isConnected(panner, splitter)).toBe(true);
    expect(isConnected(merger, nodeOf(bus.output))).toBe(true);
    // Mid собирается из обоих каналов, side — из разности.
    const midSum = splitter.outputs[0];
    expect(midSum).toBe(splitter.outputs[1]);
  });

  it('выход уходит в анализатор и дальше в колонки', () => {
    const { mock, bus } = setup();
    const analyser = only(mock, 'analyser');

    expect(isConnected(nodeOf(bus.output), analyser)).toBe(true);
    expect(isConnected(analyser, mock.destination)).toBe(true);
    expect(bus.analyser).toBeDefined();
  });

  it('stop() разъединяет узлы', () => {
    const { bus } = setup();

    bus.stop();

    expect(nodeOf(bus.output).outputs).toHaveLength(0);
    expect(nodeOf(bus.input).outputs).toHaveLength(0);
  });
});

describe('createMasterBus — накал', () => {
  it('сухая и мокрая ветки делят единицу', () => {
    const { mock, bus } = setup();
    const panner = only(mock, 'panner');
    const convolver = only(mock, 'convolver');
    const delay = only(mock, 'delay');
    const wet = fed(convolver)[0];
    const dry = feeding(mock, panner).find((node) => {
      const sources = fed(node);
      return !sources.includes(delay) && !sources.includes(convolver);
    });
    if (wet === undefined || dry === undefined) throw new Error('не найдены ветки накала');

    bus.setReverb(0.25);

    expect(lastCall(paramOf(wet, 'gain'))?.value).toBeCloseTo(0.25, 6);
    expect(lastCall(paramOf(dry, 'gain'))?.value).toBeCloseTo(0.75, 6);
  });

  it('нулевой накал — звук сухой', () => {
    const { mock, bus } = setup();
    const convolver = only(mock, 'convolver');
    const wet = fed(convolver)[0];
    if (wet === undefined) throw new Error('не найдена мокрая ветка');

    bus.setReverb(0);

    expect(lastCall(paramOf(wet, 'gain'))?.value).toBe(0);
  });
});

describe('createMasterBus — панорама', () => {
  it('панорама уходит в StereoPanner', () => {
    const { mock, bus } = setup();
    const panner = only(mock, 'panner');

    bus.setPan(-0.5);

    expect(lastCall(paramOf(panner, 'pan'))?.value).toBeCloseTo(-0.5, 6);
  });

  it('панорама не выходит за пределы шкалы', () => {
    const { mock, bus } = setup();
    const panner = only(mock, 'panner');

    bus.setPan(4);

    expect(lastCall(paramOf(panner, 'pan'))?.value).toBe(1);
  });
});

describe('createMasterBus — ширина стерео', () => {
  /** Усиление бокового канала: в нём живёт ширина. */
  const sideGain = (mock: MockAudioContext): MockAudioNode => {
    // Боковой канал — тот, что с отрицательным усилением: из него вычитается
    // разность, и он не может быть средним.
    const negative = nodesOfKind(mock, 'gain').find((node) => paramOf(node, 'gain').value < 0);
    if (negative === undefined) throw new Error('не найден боковой канал');
    const sideSum = fed(negative)[0];
    if (sideSum === undefined) throw new Error('не найдена сумма бокового канала');
    const side = fed(sideSum)[0];
    if (side === undefined) throw new Error('не найден усилитель бокового канала');
    return side;
  };

  it('нулевая ширина — моно: боковой канал заглушен', () => {
    const { mock, bus } = setup();

    bus.setWidth(0);

    expect(lastCall(paramOf(sideGain(mock), 'gain'))?.value).toBe(0);
  });

  it('половина шкалы — исходная ширина', () => {
    const { mock, bus } = setup();

    bus.setWidth(0.5);

    expect(lastCall(paramOf(sideGain(mock), 'gain'))?.value).toBeCloseTo(1, 6);
  });

  it('полная ширина — вдвое шире исходной', () => {
    const { mock, bus } = setup();

    bus.setWidth(1);

    expect(lastCall(paramOf(sideGain(mock), 'gain'))?.value).toBeCloseTo(2, 6);
  });

  it('средний канал не трогается: ширина не должна менять громкость', () => {
    const { mock, bus } = setup();
    const splitter = only(mock, 'splitter');
    const midSum = splitter.outputs[0];
    if (!(midSum instanceof MockAudioNode)) throw new Error('не найден сумматор среднего канала');
    const mid = fed(midSum)[0];
    if (mid === undefined) throw new Error('не найден усилитель среднего канала');

    bus.setWidth(1);

    expect(paramOf(mid, 'gain').value).toBe(1);
  });
});

describe('createMasterBus — задержка', () => {
  it('время задержки уходит в DelayNode', () => {
    const { mock, bus } = setup();
    const delay = only(mock, 'delay');

    bus.setDelayTime(0.3);

    expect(lastCall(paramOf(delay, 'delayTime'))?.value).toBeCloseTo(0.3, 6);
  });

  it('обратная связь не выходит за 0.7: иначе задержка «свистит» сама', () => {
    const { mock, bus } = setup();
    const delay = only(mock, 'delay');
    const feedback = feeding(mock, delay).find((node) => delay.outputs.includes(node));
    if (feedback === undefined) throw new Error('нет обратной связи');

    bus.setDelayFeedback(0.4);

    expect(lastCall(paramOf(feedback, 'gain'))?.value).toBeCloseTo(0.4, 6);

    bus.setDelayFeedback(5);
    expect(lastCall(paramOf(feedback, 'gain'))?.value).toBeCloseTo(0.7, 6);
  });
});

describe('createMasterBus — рампы', () => {
  it('изменения идут рампой, а не скачком', () => {
    const { mock, bus } = setup();
    const panner = only(mock, 'panner');

    bus.setPan(0.3);

    const call = lastCall(paramOf(panner, 'pan'));
    expect(call?.method).toBe('setTargetAtTime');
    // Постоянная времени = рампа / 3: рампа 40 мс → 13.3 мс.
    expect(call?.timeConstant).toBeCloseTo(40 / 3 / 1000, 6);
  });
});
