/**
 * Термен-голос: периодическая волна → фильтры → выход.
 *
 * Терменовский тембр
 * ------------------
 * `createPeriodicWave` из гармоник 1, 3, 5, 7 с амплитудой 1/n² —
 * «стеклянный» голос, к которому привык слушатель (docs/POSTANOVKA.md §9.1).
 * Настоящий термен так и звучит: основной тон плюс несколько «призрачных»
 * обертонов, и всё.
 *
 * Почему два осциллятора, а не один
 * ---------------------------------
 * Форма волны меняется только целиком: `setPeriodicWave` не умеет менять
 * гармоники по одной. Подмена волны на лету — щелчок. Поэтому голос держит
 * два осциллятора с разными волнами и перекрёстно их гасит: новая волна
 * попадает в «молчащий» осциллятор, старый затухает. Сумма их усилений всё
 * время равна единице, поэтому громкость не «прыгает» на смене тембра.
 *
 * Где что
 * -------
 *   input   сумма осцилляторов (точка входа голоса; всё, что попадёт
 *           сюда, пройдёт через фильтры тембра)
 *   output  сумма голоса и шумового слоя; на нём же громкость
 *
 * Вибрато
 * -------
 * Отдельный генератор синуса подмешивается в `detune` обоих осцилляторов.
 * Глубина переводится в центы: 0…1 → 0…100 центов (та же шкала, что у оси
 * вибрато микрофона).
 */

import { midiToHz } from '~/domain/audio/noteMath';
import { rampLinear, rampTarget } from '~/infrastructure/audio/ramp';

/** Настройки голоса. */
export type SynthVoiceOptions = {
  /** Номера гармоник волны: 1 — основной тон, 3, 5, 7 — обертоны. */
  readonly harmonics?: readonly number[];
  /** Показатель затухания гармоник: амплитуда n-й гармоники = 1/n^decay. */
  readonly harmonicDecay?: number;
};

/** Живой термен-голос. */
export type SynthVoice = {
  /** Вход голоса: сумма осцилляторов, дальше — фильтры тембра. */
  readonly input: GainNode;
  /** Выход голоса: сумма голоса и шума, на нём же громкость. */
  readonly output: GainNode;
  /** Высота в MIDI; переводится в Гц через `midiToHz`. */
  readonly setPitch: (midi: number, rampMs?: number) => void;
  /** Форма волны: 0 — чистый синус, 1 — полный набор гармоник. */
  readonly setTimbre: (x: number, rampMs?: number) => void;
  /** Громкость голоса, 0…1. */
  readonly setLevel: (x: number, rampMs?: number) => void;
  /** Глубина вибрато, 0…1 (0…100 центов). */
  readonly setVibratoDepth: (x: number, rampMs?: number) => void;
  /** Частота вибрато, Гц. */
  readonly setVibratoRate: (hz: number, rampMs?: number) => void;
  /** Доля шумового слоя (дыхание), 0…1. */
  readonly setNoise: (x: number, rampMs?: number) => void;
  /** Частота среза фильтров, Гц. */
  readonly setCutoff: (hz: number, rampMs?: number) => void;
  /** Резонанс фильтров, Q. */
  readonly setResonance: (q: number, rampMs?: number) => void;
  /** Остановить источники и разъединить узлы. */
  readonly stop: () => void;
};

/** Гармоники терменовского голоса по умолчанию. */
const DEFAULT_HARMONICS: readonly number[] = [1, 3, 5, 7];

/** Показатель затухания гармоник по умолчанию: амплитуда n-й гармоники = 1/n². */
const DEFAULT_HARMONIC_DECAY = 2;

/**
 * Глубина вибрато, центы, соответствующая единице шкалы.
 *
 * 100 центов — примерно полутон: глубже вибрато не слышно как вибрато,
 * мельче — не слышно вообще. Та же шкала, что у оси `mic.vibrato`.
 */
const VIBRATO_DEPTH_CENTS_FULL_SCALE = 100;

/**
 * Времена рамп по умолчанию, мс.
 *
 * Ровно те же, что у банка параметров (docs/INPUT-BUS.md §4): голос должен
 * звучать так же, как описано в банке, даже если приложение не прислало
 * время рампы.
 */
const DEFAULT_PITCH_RAMP_MS = 15;
const DEFAULT_TIMBRE_RAMP_MS = 80;
const DEFAULT_LEVEL_RAMP_MS = 30;
const DEFAULT_VIBRATO_DEPTH_RAMP_MS = 120;
const DEFAULT_VIBRATO_RATE_RAMP_MS = 200;
const DEFAULT_NOISE_RAMP_MS = 60;
const DEFAULT_CUTOFF_RAMP_MS = 40;
const DEFAULT_RESONANCE_RAMP_MS = 40;

/** Нижняя граница частоты среза, Гц: ниже фильтр уже ничего не пропускает. */
const MIN_CUTOFF_HZ = 20;

/** Верхняя граница частоты среза, Гц: выше Найквиста фильтр «свистит». */
const MAX_CUTOFF_HZ = 20000;

/** Нижняя граница резонанса: Q = 0 делает фильтр вырожденным. */
const MIN_RESONANCE = 0.0001;

/**
 * Верхняя граница резонанса.
 *
 * Фильтра два, и они каскадом: пики на срезе перемножаются (примерно
 * Q²), поэтому Q = 18 из банка давал бы подъём в тысячи раз — фильтр
 * самовозбуждался, и звук «хрипел» на любой громкости. 8 на каскаде
 * остаётся выразительным, но управляемым; остальное прибирает
 * ограничитель шины.
 */
const MAX_RESONANCE = 8;

/** Длина шумового буфера, с: хватает на петлю без заметного повтора. */
const NOISE_BUFFER_SECONDS = 2;

/** Нижняя частота шумового слоя, Гц: «дыхание» — это шум повыше. */
const NOISE_LOW_CUTOFF_HZ = 1000;

/**
 * Наибольшая громкость шумового слоя, доли полной шкалы.
 *
 * Буфер — белый шум почти полной шкалы (±1), и усиление 1.0 превращало
 * слой в шипение, которое заглушало голос («шуршит» — жалоба игрока).
 * Слой — краска для дыхания, а не солист: единица шкалы = 0.2 усиления.
 */
const NOISE_MAX_GAIN = 0.2;

const clamp = (value: number, min: number, max: number): number =>
  value < min ? min : value > max ? max : value;

const clamp01 = (value: number): number => clamp(value, 0, 1);

/**
 * Амплитуды гармоник для тембра `x`.
 *
 * Основной тон всегда единица: он и есть голос. Обертоны растут с `x`,
 * поэтому параметр монотонен — больше `x` означает «ярче», а не «иначе».
 */
const harmonicAmplitudes = (
  harmonics: readonly number[],
  decay: number,
  x: number,
): readonly number[] => {
  const timbre = clamp01(x);
  return harmonics.map((harmonic, index) =>
    index === 0 ? 1 : timbre / harmonic ** decay,
  );
};

/**
 * Собрать периодическую волну по гармоникам.
 *
 * `disableNormalization: false` — волна нормализуется браузером: при смене
 * тембра набор гармоник меняется, и без нормализации громкость прыгала бы
 * вместе с ним.
 */
const createWave = (
  ctx: AudioContext,
  harmonics: readonly number[],
  amplitudes: readonly number[],
): PeriodicWave => {
  const maxHarmonic = harmonics.reduce((max, harmonic) => Math.max(max, harmonic), 1);
  const real = new Float32Array(maxHarmonic + 1);
  const imag = new Float32Array(maxHarmonic + 1);
  harmonics.forEach((harmonic, index) => {
    if (harmonic <= 0 || harmonic > maxHarmonic) return;
    imag[harmonic] = amplitudes[index] ?? 0;
  });
  return ctx.createPeriodicWave(real, imag, { disableNormalization: false });
};

/** Буфер белого шума для шумового слоя. */
const createNoiseBuffer = (ctx: AudioContext): AudioBuffer => {
  const length = Math.max(1, Math.round(ctx.sampleRate * NOISE_BUFFER_SECONDS));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i += 1) {
    data[i] = Math.random() * 2 - 1;
  }
  return buffer;
};

/**
 * Создать термен-голос.
 *
 * @param ctx         звуковой контекст
 * @param destination куда подключается выход голоса
 * @param options     настройки гармоник
 */
export const createSynthVoice = (
  ctx: AudioContext,
  destination: AudioNode,
  options?: SynthVoiceOptions,
): SynthVoice => {
  const harmonics = options?.harmonics ?? DEFAULT_HARMONICS;
  const harmonicDecay = options?.harmonicDecay ?? DEFAULT_HARMONIC_DECAY;
  const now = ctx.currentTime;

  // Сумма осцилляторов: всё, что попадёт в `input`, пойдёт через фильтры.
  const input = ctx.createGain();
  const filter1 = ctx.createBiquadFilter();
  filter1.type = 'lowpass';
  const filter2 = ctx.createBiquadFilter();
  filter2.type = 'lowpass';
  const output = ctx.createGain();
  // Голос молчит, пока приложение не откроет уровень: иначе приложение
  // стартовало бы с постоянным тоном на частоте по умолчанию.
  output.gain.value = 0;

  input.connect(filter1);
  filter1.connect(filter2);
  filter2.connect(output);
  output.connect(destination);

  // ── Два осциллятора для кроссфейда тембра ─────────────────────────────
  const oscA = ctx.createOscillator();
  const oscB = ctx.createOscillator();
  const gainA = ctx.createGain();
  const gainB = ctx.createGain();
  gainA.gain.value = 1;
  gainB.gain.value = 0;
  oscA.connect(gainA);
  oscB.connect(gainB);
  gainA.connect(input);
  gainB.connect(input);

  // Стартовая волна — полный набор гармоник («стеклянный» голос).
  const fullWave = createWave(ctx, harmonics, harmonicAmplitudes(harmonics, harmonicDecay, 1));
  oscA.setPeriodicWave(fullWave);
  oscB.setPeriodicWave(fullWave);

  // Какой осциллятор сейчас звучит: `active` — тот, у которого усиление 1.
  let active: 'a' | 'b' = 'a';

  // ── Вибрато ────────────────────────────────────────────────────────────
  const vibrato = ctx.createOscillator();
  vibrato.type = 'sine';
  const vibratoDepth = ctx.createGain();
  vibratoDepth.gain.value = 0;
  vibrato.connect(vibratoDepth);
  vibratoDepth.connect(oscA.detune);
  vibratoDepth.connect(oscB.detune);

  // ── Шумовой слой (дыхание) ─────────────────────────────────────────────
  const noise = ctx.createBufferSource();
  noise.buffer = createNoiseBuffer(ctx);
  noise.loop = true;
  const noiseFilter = ctx.createBiquadFilter();
  noiseFilter.type = 'highpass';
  noiseFilter.frequency.value = NOISE_LOW_CUTOFF_HZ;
  const noiseGain = ctx.createGain();
  noiseGain.gain.value = 0;
  noise.connect(noiseFilter);
  noiseFilter.connect(noiseGain);
  noiseGain.connect(output);

  oscA.start(now);
  oscB.start(now);
  vibrato.start(now);
  noise.start(now);

  const setPitch = (midi: number, rampMs: number = DEFAULT_PITCH_RAMP_MS): void => {
    const hz = midiToHz(midi);
    const at = ctx.currentTime;
    // Высота — линейная рампа: слышно «перебор» частоты, и ровный ход по
    // частоте звучит честнее экспоненциального подхода к цели.
    rampLinear(oscA.frequency, hz, rampMs, at);
    rampLinear(oscB.frequency, hz, rampMs, at);
  };

  const setTimbre = (x: number, rampMs: number = DEFAULT_TIMBRE_RAMP_MS): void => {
    const wave = createWave(ctx, harmonics, harmonicAmplitudes(harmonics, harmonicDecay, x));
    const at = ctx.currentTime;
    const idle = active === 'a' ? oscB : oscA;
    const idleGain = active === 'a' ? gainB : gainA;
    const activeGain = active === 'a' ? gainA : gainB;
    // Новая волна попадает в молчащий осциллятор: подмена волны на лету
    // слышна как щелчок, а здесь она происходит в тишине.
    idle.setPeriodicWave(wave);
    idleGain.gain.cancelScheduledValues(at);
    activeGain.gain.cancelScheduledValues(at);
    if (rampMs <= 0) {
      idleGain.gain.setValueAtTime(1, at);
      activeGain.gain.setValueAtTime(0, at);
    } else {
      // Сумма усилений остаётся единицей: кроссфейд линейный, иначе громкость
      // на смене тембра «проседала» бы.
      idleGain.gain.setValueAtTime(idleGain.gain.value, at);
      idleGain.gain.linearRampToValueAtTime(1, at + rampMs / 1000);
      activeGain.gain.setValueAtTime(activeGain.gain.value, at);
      activeGain.gain.linearRampToValueAtTime(0, at + rampMs / 1000);
    }
    active = active === 'a' ? 'b' : 'a';
  };

  const setLevel = (x: number, rampMs: number = DEFAULT_LEVEL_RAMP_MS): void => {
    rampTarget(output.gain, clamp01(x), rampMs, ctx.currentTime);
  };

  const setVibratoDepth = (
    x: number,
    rampMs: number = DEFAULT_VIBRATO_DEPTH_RAMP_MS,
  ): void => {
    rampTarget(
      vibratoDepth.gain,
      clamp01(x) * VIBRATO_DEPTH_CENTS_FULL_SCALE,
      rampMs,
      ctx.currentTime,
    );
  };

  const setVibratoRate = (hz: number, rampMs: number = DEFAULT_VIBRATO_RATE_RAMP_MS): void => {
    rampTarget(vibrato.frequency, Math.max(0, hz), rampMs, ctx.currentTime);
  };

  const setNoise = (x: number, rampMs: number = DEFAULT_NOISE_RAMP_MS): void => {
    rampTarget(noiseGain.gain, clamp01(x) * NOISE_MAX_GAIN, rampMs, ctx.currentTime);
  };

  const setCutoff = (hz: number, rampMs: number = DEFAULT_CUTOFF_RAMP_MS): void => {
    const cutoff = clamp(hz, MIN_CUTOFF_HZ, MAX_CUTOFF_HZ);
    const at = ctx.currentTime;
    rampTarget(filter1.frequency, cutoff, rampMs, at);
    rampTarget(filter2.frequency, cutoff, rampMs, at);
  };

  const setResonance = (q: number, rampMs: number = DEFAULT_RESONANCE_RAMP_MS): void => {
    const resonance = clamp(q, MIN_RESONANCE, MAX_RESONANCE);
    const at = ctx.currentTime;
    rampTarget(filter1.Q, resonance, rampMs, at);
    rampTarget(filter2.Q, resonance, rampMs, at);
  };

  const stop = (): void => {
    for (const source of [oscA, oscB, vibrato, noise]) {
      try {
        source.stop();
      } catch {
        /* источник уже остановлен — ничего страшного */
      }
    }
    for (const node of [
      input,
      filter1,
      filter2,
      output,
      gainA,
      gainB,
      vibrato,
      vibratoDepth,
      noise,
      noiseFilter,
      noiseGain,
    ]) {
      node.disconnect();
    }
  };

  return {
    input,
    output,
    setPitch,
    setTimbre,
    setLevel,
    setVibratoDepth,
    setVibratoRate,
    setNoise,
    setCutoff,
    setResonance,
    stop,
  };
};
