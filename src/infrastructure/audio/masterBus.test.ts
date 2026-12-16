import { describe, expect, it } from 'vitest';

import { createMasterBus } from '~/infrastructure/audio/masterBus';
import {
  MockAudioNode,
  MockAudioContext,
  asAudioNode,
  fedFrom,
  fedIntoOutput,
  feedingInto,
  feedingIntoInput,
  incomingConnections,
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

/**
 * Линейная комбинация каналов: сигнал = `left`·L + `right`·R.
 *
 * Так описывается любой линейный участок графа: суммирование входов и
 * умножение на коэффициент. Мид/сайд-матрица — тоже линейный участок, и
 * её можно посчитать целиком, а не «на глаз посмотреть, куда что подключено».
 */
type Channels = {
  readonly left: number;
  readonly right: number;
};

const ZERO: Channels = { left: 0, right: 0 };

const addChannels = (a: Channels, b: Channels): Channels => ({
  left: a.left + b.left,
  right: a.right + b.right,
});

/**
 * Коэффициент узла с учётом последней рампы.
 *
 * Рампа ведёт параметр к целевому значению, поэтому для проверки матрицы
 * берётся цель рампы, а не текущее значение: иначе после `setWidth` пришлось
 * бы ждать, пока параметр «доедет». У узлов без `gain` коэффициент равен 1.
 */
const effectiveGain = (node: MockAudioNode): number => {
  const param = node.params['gain'];
  if (param === undefined) return 1;
  const call = lastCall(param);
  return call === undefined ? param.value : call.value;
};

/**
 * Сигнал, который источник отдаёт в указанный выход.
 *
 * Считается по записанной моком топологии: узел складывает свои входы, а
 * `gain` умножает сумму на свой коэффициент. Сплиттер — особый случай: его
 * выходы и есть каналы (0 — левый, 1 — правый).
 */
const signalOf = (
  mock: MockAudioContext,
  source: MockAudioNode,
  output: number,
  path: ReadonlySet<MockAudioNode>,
): Channels => {
  if (source.kind === 'splitter') {
    return output === 0 ? { left: 1, right: 0 } : { left: 0, right: 1 };
  }
  // Петля: в ветке ширины её быть не должно, но обход не должен зависать.
  if (path.has(source)) return ZERO;
  const next = new Set(path);
  next.add(source);
  const sum = coefficientsOf(mock, source, next);
  const gain = effectiveGain(source);
  return { left: sum.left * gain, right: sum.right * gain };
};

/** Коэффициенты сигнала узла по входам L и R. */
const coefficientsOf = (
  mock: MockAudioContext,
  node: MockAudioNode,
  path: ReadonlySet<MockAudioNode> = new Set(),
): Channels =>
  incomingConnections(mock, node).reduce<Channels>(
    (acc, { source, output }) => addChannels(acc, signalOf(mock, source, output, path)),
    ZERO,
  );

/** Единственный узел в списке; отсутствие — ошибка теста. */
const onlyNode = (nodes: MockAudioNode[], what: string): MockAudioNode => {
  const found = nodes[0];
  if (found === undefined) throw new Error(`не найден ${what}`);
  return found;
};

/**
 * Каналы на выходе шины для входа (L, R).
 *
 * Вход merger'а 0 — левый канал, вход 1 — правый; коэффициенты берутся из
 * той топологии, которую записал мок. Поэтому проверка честная: если
 * восстановление собрано неверно (например, `mid` ушёл влево, а `side` —
 * вправо), числа сойдутся не с теми, что ожидает музыка.
 */
const render = (mock: MockAudioContext, left: number, right: number): Channels => {
  const merger = only(mock, 'merger');
  const outLeft = coefficientsOf(mock, onlyNode(feedingIntoInput(mock, merger, 0), 'левая сумма'));
  const outRight = coefficientsOf(mock, onlyNode(feedingIntoInput(mock, merger, 1), 'правая сумма'));
  return {
    left: outLeft.left * left + outLeft.right * right,
    right: outRight.left * left + outRight.right * right,
  };
};

/** Сравнить каналы с допуском на ошибки счёта. */
const expectChannels = (actual: Channels, expected: Channels): void => {
  expect(actual.left).toBeCloseTo(expected.left, 6);
  expect(actual.right).toBeCloseTo(expected.right, 6);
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

  it('выход идёт через ограничитель в анализатор и дальше в колонки', () => {
    const { mock, bus } = setup();
    const analyser = only(mock, 'analyser');
    const limiter = only(mock, 'compressor');

    expect(isConnected(nodeOf(bus.output), limiter)).toBe(true);
    expect(isConnected(limiter, analyser)).toBe(true);
    expect(isConnected(analyser, mock.destination)).toBe(true);
    expect(bus.analyser).toBeDefined();
  });

  it('ограничитель прибирает только пики: порог −6 дБФС, мягкое колено', () => {
    const { mock } = setup();
    const limiter = only(mock, 'compressor');

    expect(paramOf(limiter, 'threshold').value).toBe(-6);
    expect(paramOf(limiter, 'knee').value).toBe(6);
    expect(paramOf(limiter, 'ratio').value).toBe(16);
    expect(paramOf(limiter, 'attack').value).toBeCloseTo(0.002, 6);
    expect(paramOf(limiter, 'release').value).toBeCloseTo(0.25, 6);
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
  /**
   * Усиление бокового сигнала: в нём живёт ширина.
   *
   * Ищем по структуре, а не по знаку коэффициента: боковой сигнал отличается
   * от среднего тем, что собирается из разности каналов — в него сходятся
   * две отдельные ветки, каждая из своего канала сплиттера.
   */
  const sideGain = (mock: MockAudioContext): MockAudioNode => {
    const splitter = only(mock, 'splitter');
    const fromLeft = fedIntoOutput(splitter, 0);
    const fromRight = fedIntoOutput(splitter, 1);
    // Средний сигнал приходит из обоих каналов, боковой — из одного.
    const midSum = fromLeft.find((node) => fromRight.includes(node));
    if (midSum === undefined) throw new Error('не найден сумматор среднего канала');
    const sideLeft = fromLeft.find((node) => node !== midSum);
    const sideRight = fromRight.find((node) => node !== midSum);
    if (sideLeft === undefined || sideRight === undefined) {
      throw new Error('не найдены ветки бокового канала');
    }
    // Сумма бокового канала — та, в которую приходят обе ветки. Именно
    // «приходят», а не «подключены к»: к веткам подключён ещё и сплиттер.
    const sideSum = mock.nodes.find((node) => {
      const sources = incomingConnections(mock, node).map((connection) => connection.source);
      return sources.includes(sideLeft) && sources.includes(sideRight);
    });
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

/**
 * Восстановление mid/side: проверка числами.
 *
 * Мерджер не смешивает каналы — каждый его вход попадает в свой канал
 * выхода. Поэтому «собрать mid/side» недостаточно: важно, что именно
 * пришло в левый канал, а что — в правый. Проверка идёт по топологии,
 * записанной моком: коэффициенты берутся из графа, а не из намерения.
 */
describe('createMasterBus — восстановление mid/side', () => {
  it('при исходной ширине стерео-картинка не меняется', () => {
    const { mock, bus } = setup();

    bus.setWidth(0.5);

    // w = 1: outL = mid − side = L, outR = mid + side = R.
    expectChannels(render(mock, 1, 1), { left: 1, right: 1 });
    expectChannels(render(mock, 1, 0), { left: 1, right: 0 });
    expectChannels(render(mock, 0, 1), { left: 0, right: 1 });
  });

  it('моно-источник слышен в обоих каналах', () => {
    const { mock, bus } = setup();

    bus.setWidth(0.5);

    // Голос — моно: L = R. Раньше `side` уходил в правый канал, а `mid` — в
    // левый, и инструмент звучал только в одном наушнике.
    expectChannels(render(mock, 1, 1), { left: 1, right: 1 });
  });

  it('нулевая ширина — моно: каналы совпадают', () => {
    const { mock, bus } = setup();

    bus.setWidth(0);

    // w = 0: outL = outR = mid = (L + R) / 2.
    expectChannels(render(mock, 1, 1), { left: 1, right: 1 });
    expectChannels(render(mock, 1, 0), { left: 0.5, right: 0.5 });
    expectChannels(render(mock, 0, 1), { left: 0.5, right: 0.5 });
  });

  it('полная ширина — боковой сигнал вдвое сильнее исходного', () => {
    const { mock, bus } = setup();

    bus.setWidth(1);

    // w = 2: outL = mid − 2·side = 1.5L − 0.5R, outR = mid + 2·side = 1.5R − 0.5L.
    expectChannels(render(mock, 1, 0), { left: 1.5, right: -0.5 });
    expectChannels(render(mock, 0, 1), { left: -0.5, right: 1.5 });
    expectChannels(render(mock, 1, 1), { left: 1, right: 1 });
  });

  it('сумма каналов не меняется: ширина двигает картинку, а не громкость', () => {
    const { mock, bus } = setup();

    for (const width of [0, 0.5, 1]) {
      bus.setWidth(width);
      const out = render(mock, 1, 0);
      expect(out.left + out.right).toBeCloseTo(1, 6);
    }
  });

  it('левый канал мерджера — левая сумма, правый — правая', () => {
    const { mock } = setup();
    const merger = only(mock, 'merger');

    // Индексы входов важны: у merger'а вход 0 — это левый канал.
    expect(feedingIntoInput(mock, merger, 0)).toHaveLength(1);
    expect(feedingIntoInput(mock, merger, 1)).toHaveLength(1);
    expect(feedingIntoInput(mock, merger, 0)[0]).not.toBe(feedingIntoInput(mock, merger, 1)[0]);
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
