/**
 * Мок Web Audio: граф, который помнит всё.
 *
 * Зачем он
 * --------
 * Настоящего Web Audio в Node нет, а юнит-тест звука должен проверять не
 * «как это звучит», а устройство графа: кто с кем соединён, какие значения
 * записаны в параметры и какими рампами. Без мока пришлось бы либо писать
 * звуковой движок целиком, либо проверять руками.
 *
 * Что мок НЕ делает
 * -----------------
 * Он не считает звук: ни суммирования каналов, ни фильтрации, ни свёртки.
 * Поэтому утверждения вида «сумма громкости не изменилась» здесь
 * непроверяемы — проверяются только намерения: куда что подключено и какими
 * рампами меняется.
 *
 * Индексы подключений
 * --------------------
 * `connect` помнит не только цель, но и номер выхода источника и номер
 * входа цели. Для сплиттера и мерджера эти номера — номера каналов, и
 * именно на них чаще всего и ломается ширина стерео: подключить `mid` во
 * вход 0 и `side` во вход 1 — значит получить «mid влево, side вправо»
 * вместо восстановления матрицы. Без индексов такой дефект невидим.
 *
 * Журнал параметров
 * ------------------
 * Каждый `AudioParam` помнит вызовы: тест проверяет не текущее значение, а
 * сам факт и параметры рампы (`linearRampToValueAtTime` против
 * `setTargetAtTime` — это разные способы исказить звук по-разному).
 */

/** Вызов параметра, попавший в журнал. */
export type ParamCall = {
  readonly method:
    | 'setValueAtTime'
    | 'linearRampToValueAtTime'
    | 'setTargetAtTime'
    | 'cancelScheduledValues';
  readonly value: number;
  readonly time: number;
  /** Постоянная времени экспоненциальной рампы, с. */
  readonly timeConstant?: number;
};

/** Параметр звука, который помнит все свои вызовы. */
export class MockAudioParam {
  readonly calls: ParamCall[] = [];
  value: number;

  constructor(value: number) {
    this.value = value;
  }

  setValueAtTime(value: number, time: number): this {
    this.calls.push({ method: 'setValueAtTime', value, time });
    this.value = value;
    return this;
  }

  linearRampToValueAtTime(value: number, time: number): this {
    this.calls.push({ method: 'linearRampToValueAtTime', value, time });
    this.value = value;
    return this;
  }

  setTargetAtTime(value: number, time: number, timeConstant: number): this {
    this.calls.push({
      method: 'setTargetAtTime',
      value,
      time,
      ...(timeConstant === undefined ? {} : { timeConstant }),
    });
    return this;
  }

  cancelScheduledValues(time: number): this {
    this.calls.push({ method: 'cancelScheduledValues', value: this.value, time });
    return this;
  }
}

/** Куда можно подключиться: узел или параметр узла. */
export type MockAudioTarget = MockAudioNode | MockAudioParam;

/**
 * Подключение узла к цели.
 *
 * `output` — номер выхода источника (у сплиттера это номер канала),
 * `input` — номер входа цели (у мерджера это номер канала). В настоящем
 * Web Audio это те же номера, что и в `connect(node, output, input)`.
 */
export type Connection = {
  /** Куда подключено. */
  readonly target: MockAudioTarget;
  /** Номер выхода источника. */
  readonly output: number;
  /** Номер входа цели. */
  readonly input: number;
};

/** Узел графа. */
export class MockAudioNode {
  /** Имя узла: 'oscillator', 'gain', 'biquad', … */
  readonly kind: string;
  /** Параметры узла по именам. */
  readonly params: Record<string, MockAudioParam> = {};
  /** Подключения узла: куда, из какого выхода и в какой вход. */
  readonly connections: Connection[] = [];
  /**
   * Параметры как отдельные свойства — как в настоящем Web Audio
   * (`node.gain`, `node.frequency`). Нужен именно такой доступ: код движка
   * пишет `output.gain.value = 0`, и мок должен вести себя так же.
   */
  gain: MockAudioParam | null = null;
  frequency: MockAudioParam | null = null;
  detune: MockAudioParam | null = null;
  Q: MockAudioParam | null = null;
  pan: MockAudioParam | null = null;
  delayTime: MockAudioParam | null = null;
  threshold: MockAudioParam | null = null;
  knee: MockAudioParam | null = null;
  ratio: MockAudioParam | null = null;
  attack: MockAudioParam | null = null;
  release: MockAudioParam | null = null;
  /** Тип узла: 'sine' у осциллятора, 'lowpass' у фильтра. */
  type = 'sine';
  /** Буфер источника шума. */
  buffer: MockAudioBuffer | null = null;
  /** Зациклен ли источник. */
  loop = false;
  /** Размер БПФ анализатора. */
  fftSize = 2048;
  /** Сколько входов у узла (сплиттер/мерджер). */
  numberOfInputs = 1;
  /** Сколько выходов у узла (сплиттер/мерджер). */
  numberOfOutputs = 1;
  /** Запущен ли источник. */
  started = false;
  /** Остановлен ли источник. */
  stopped = false;
  /** Момент запуска источника, с. */
  startWhen: number | null = null;
  /** Момент остановки источника, с. */
  stopWhen: number | null = null;
  /** Обработчик окончания источника (как onended у Web Audio). */
  onended: (() => void) | null = null;
  /** Последняя заданная волна осциллятора. */
  wave: MockPeriodicWave | null = null;
  /** Сколько раз осциллятору задавали волну: по счёту видно, кто «свежий». */
  waveSetCount = 0;

  constructor(kind: string) {
    this.kind = kind;
  }

  /** Создать параметр узла: он доступен и по имени, и как свойство. */
  addParam(name: string, initial: number): MockAudioParam {
    const param = new MockAudioParam(initial);
    this.params[name] = param;
    if (name === 'gain') this.gain = param;
    else if (name === 'frequency') this.frequency = param;
    else if (name === 'detune') this.detune = param;
    else if (name === 'Q') this.Q = param;
    else if (name === 'pan') this.pan = param;
    else if (name === 'delayTime') this.delayTime = param;
    // У DynamicsCompressorNode эти параметры — свойства AudioParam: без
    // их публикации код шины (`limiter.threshold.value = …`) падал бы на
    // моке, хотя на настоящем контексте он корректен.
    else if (name === 'threshold') this.threshold = param;
    else if (name === 'knee') this.knee = param;
    else if (name === 'ratio') this.ratio = param;
    else if (name === 'attack') this.attack = param;
    else if (name === 'release') this.release = param;
    return param;
  }

  /** Куда узел подключён. */
  get outputs(): MockAudioTarget[] {
    return this.connections.map((connection) => connection.target);
  }

  /**
   * Подключить узел к цели.
   *
   * Номера выхода и входа запоминаются: по ним видно, в какой канал ушёл
   * сигнал — без этого ошибку «mid влево, side вправо» не поймать.
   */
  connect(target: MockAudioTarget, output = 0, input = 0): MockAudioTarget {
    this.connections.push({ target, output, input });
    return target;
  }

  disconnect(): void {
    this.connections.length = 0;
  }

  start(when?: number): void {
    this.started = true;
    this.startWhen = when ?? null;
  }

  stop(when?: number): void {
    this.stopped = true;
    this.stopWhen = when ?? null;
  }

  setPeriodicWave(wave: MockPeriodicWave): void {
    this.wave = wave;
    this.waveSetCount += 1;
  }
}

/** Периодическая волна. */
export type MockPeriodicWave = {
  readonly real: Float32Array;
  readonly imag: Float32Array;
  readonly disableNormalization: boolean;
};

/** Буфер звука. */
export type MockAudioBuffer = {
  readonly numberOfChannels: number;
  readonly length: number;
  readonly sampleRate: number;
  readonly duration: number;
  getChannelData(channel: number): Float32Array;
};

/**
 * Мок контекста звука.
 *
 * Часы (`currentTime`) двигаются только вручную: тест решает, когда прошло
 * время, — иначе рампы «переехали» бы вместе с реальным временем.
 */
export class MockAudioContext {
  readonly sampleRate: number;
  readonly latencyHint: AudioContextLatencyCategory | undefined;
  currentTime = 0;
  state: AudioContextState = 'running';
  /** Все узлы, созданные в этом контексте. */
  readonly nodes: MockAudioNode[] = [];
  readonly destination: MockAudioNode;
  /** Был ли контекст закрыт. */
  closed = false;
  /** Журнал suspend(): тест проверяет «выключение» инструмента. */
  suspended = false;

  constructor(options?: { readonly sampleRate?: number; readonly latencyHint?: AudioContextLatencyCategory }) {
    this.sampleRate = options?.sampleRate ?? 44100;
    this.latencyHint = options?.latencyHint;
    this.destination = this.node('destination');
  }

  /** Создать узел и запомнить его. */
  node(kind: string): MockAudioNode {
    const node = new MockAudioNode(kind);
    this.nodes.push(node);
    return node;
  }

  /** Параметр узла по имени; если параметра нет — создаётся пустой. */
  param(node: MockAudioNode, name: string): MockAudioParam {
    const existing = node.params[name];
    if (existing !== undefined) return existing;
    return node.addParam(name, 0);
  }

  createGain(): MockAudioNode {
    const node = this.node('gain');
    node.addParam('gain', 1);
    return node;
  }

  createOscillator(): MockAudioNode {
    const node = this.node('oscillator');
    node.type = 'sine';
    node.addParam('frequency', 440);
    node.addParam('detune', 0);
    return node;
  }

  createBiquadFilter(): MockAudioNode {
    const node = this.node('biquad');
    node.type = 'lowpass';
    node.addParam('frequency', 350);
    node.addParam('Q', 1);
    node.addParam('gain', 0);
    node.addParam('detune', 0);
    return node;
  }

  createStereoPanner(): MockAudioNode {
    const node = this.node('panner');
    node.addParam('pan', 0);
    return node;
  }

  createChannelSplitter(numberOfOutputs: number): MockAudioNode {
    const node = this.node('splitter');
    node.numberOfOutputs = numberOfOutputs;
    return node;
  }

  createChannelMerger(numberOfInputs: number): MockAudioNode {
    const node = this.node('merger');
    node.numberOfInputs = numberOfInputs;
    return node;
  }

  createDelay(): MockAudioNode {
    const node = this.node('delay');
    node.addParam('delayTime', 0);
    return node;
  }

  createConvolver(): MockAudioNode {
    return this.node('convolver');
  }

  createDynamicsCompressor(): MockAudioNode {
    const node = this.node('compressor');
    // Значения — типовые умолчания Web Audio: тест проверяет свои
    // установки, а не эти.
    node.addParam('threshold', -24);
    node.addParam('knee', 30);
    node.addParam('ratio', 12);
    node.addParam('attack', 0.003);
    node.addParam('release', 0.25);
    return node;
  }

  createAnalyser(): MockAudioNode {
    return this.node('analyser');
  }

  async suspend(): Promise<void> {
    this.suspended = true;
  }

  createBufferSource(): MockAudioNode {
    return this.node('bufferSource');
  }

  createBuffer(channels: number, length: number, sampleRate: number): MockAudioBuffer {
    const data: Float32Array[] = [];
    for (let i = 0; i < channels; i += 1) data.push(new Float32Array(length));
    return {
      numberOfChannels: channels,
      length,
      sampleRate,
      duration: length / sampleRate,
      getChannelData(channel: number): Float32Array {
        const channelData = data[channel];
        if (channelData === undefined) throw new Error(`нет канала ${channel}`);
        return channelData;
      },
    };
  }

  createPeriodicWave(
    real: Float32Array,
    imag: Float32Array,
    options?: { readonly disableNormalization?: boolean },
  ): MockPeriodicWave {
    return {
      real,
      imag,
      disableNormalization: options?.disableNormalization ?? false,
    };
  }

  async resume(): Promise<void> {
    this.state = 'running';
  }

  async close(): Promise<void> {
    this.state = 'closed';
    this.closed = true;
  }
}

/** Узлы графа данного вида — искать по всему моку. */
export const nodesOfKind = (ctx: MockAudioContext, kind: string): MockAudioNode[] =>
  ctx.nodes.filter((node) => node.kind === kind);

/** Узлы, в которые уходит сигнал данного узла. */
export const fedFrom = (node: MockAudioNode): MockAudioNode[] =>
  node.outputs.filter((target): target is MockAudioNode => target instanceof MockAudioNode);

/** Узлы, которые подключены к данному (кто в него подаёт сигнал). */
export const feedingInto = (ctx: MockAudioContext, target: MockAudioNode): MockAudioNode[] =>
  ctx.nodes.filter((node) => node.outputs.includes(target));

/**
 * Узлы, подключённые к указанному выходу узла.
 *
 * У сплиттера выход — это канал: выход 0 — левый, выход 1 — правый.
 */
export const fedIntoOutput = (node: MockAudioNode, output: number): MockAudioNode[] =>
  node.connections
    .filter((connection) => connection.output === output)
    .map((connection) => connection.target)
    .filter((target): target is MockAudioNode => target instanceof MockAudioNode);

/**
 * Узлы, подключённые к указанному входу узла.
 *
 * У мерджера вход — это канал: вход 0 — левый, вход 1 — правый. Именно
 * поэтому индекс входа надо помнить: «подключено в merger» ничего не
 * говорит о том, в какой канал ушёл сигнал.
 */
export const feedingIntoInput = (
  ctx: MockAudioContext,
  target: MockAudioNode,
  input: number,
): MockAudioNode[] =>
  ctx.nodes.filter((source) =>
    source.connections.some(
      (connection) => connection.target === target && connection.input === input,
    ),
  );

/**
 * Подключения, ведущие в узел: откуда и из какого выхода.
 *
 * Номер выхода нужен, чтобы отличить левый канал от правого: у сплиттера
 * один и тот же узел отдаёт оба канала разными выходами.
 */
export const incomingConnections = (
  ctx: MockAudioContext,
  target: MockAudioNode,
): { readonly source: MockAudioNode; readonly output: number }[] =>
  ctx.nodes.flatMap((source) =>
    source.connections
      .filter((connection) => connection.target === target)
      .map((connection) => ({ source, output: connection.output })),
  );

/** Настоящий тип Web Audio для узла мока. */
export const asAudioNode = (node: MockAudioNode): AudioNode => node as unknown as AudioNode;

/** Подключён ли `from` к `to`. */
export const isConnected = (from: MockAudioNode, to: MockAudioNode): boolean =>
  from.outputs.includes(to);

/** Последний вызов параметра. */
export const lastCall = (param: MockAudioParam): ParamCall | undefined =>
  param.calls.length > 0 ? param.calls[param.calls.length - 1] : undefined;
