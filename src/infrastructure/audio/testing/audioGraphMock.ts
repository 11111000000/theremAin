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

/** Узел графа. */
export class MockAudioNode {
  /** Имя узла: 'oscillator', 'gain', 'biquad', … */
  readonly kind: string;
  /** Параметры узла по именам. */
  readonly params: Record<string, MockAudioParam> = {};
  /** Куда узел подключён. */
  readonly outputs: MockAudioTarget[] = [];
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
    return param;
  }

  connect(target: MockAudioTarget): MockAudioTarget {
    this.outputs.push(target);
    return target;
  }

  disconnect(): void {
    this.outputs.length = 0;
  }

  start(): void {
    this.started = true;
  }

  stop(): void {
    this.stopped = true;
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

  createAnalyser(): MockAudioNode {
    return this.node('analyser');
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

/** Настоящий тип Web Audio для узла мока. */
export const asAudioNode = (node: MockAudioNode): AudioNode => node as unknown as AudioNode;

/** Подключён ли `from` к `to`. */
export const isConnected = (from: MockAudioNode, to: MockAudioNode): boolean =>
  from.outputs.includes(to);

/** Последний вызов параметра. */
export const lastCall = (param: MockAudioParam): ParamCall | undefined =>
  param.calls.length > 0 ? param.calls[param.calls.length - 1] : undefined;
