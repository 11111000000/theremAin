/**
 * Звуковой движок: контекст, голос, шина и порт звука.
 *
 * Что это такое
 * --------------
 * Приложение не знает, как устроен звук: где фильтр, где генератор, где
 * реверб. Оно знает одно — «у звука есть набор живых параметров, и их можно
 * менять». Эта граница описана типом `SoundPort`
 * (`src/domain/params/types.ts`), и движок — её единственная реализация.
 *
 * Поэтому здесь нет ни знаний о приложении, ни о привязках: движок умеет
 * ровно две вещи — принять «параметр id = значение» и отдать время звуковых
 * часов. Что привязать к высоте, решает привязка, а не движок.
 *
 * Раскладка
 * ----------
 *   voice.output → voiceMix (параметр `mix.voice`) → bus.input
 *   percussion.output → percussionMix (параметр `mix.percussion`) → bus.input
 *   bass.output → bassMix (параметр `mix.bass`) → bus.input
 *   bus.output → limiter → analyser → destination
 *
 * Молчание на старте
 * ------------------
 * Голос начинает с нулевой громкости: приложение открывает уровень через
 * привязку (обычно — от звука микрофона). Иначе движок стартовал бы с
 * постоянным тоном на частоте по умолчанию, ещё до того, как человек
 * что-то сделал.
 */

import { createDefaultParamBank } from '~/domain/params/bank';
import type { ActionId, ParamId, SoundPort } from '~/domain/params/types';
import { createBassVoice } from '~/infrastructure/audio/bass';
import { createHarmonyVoice } from '~/infrastructure/audio/harmonyVoice';
import { createMasterBus } from '~/infrastructure/audio/masterBus';
import { createPercussionVoice } from '~/infrastructure/audio/percussion';
import { rampTarget } from '~/infrastructure/audio/ramp';
import { createSynthVoice } from '~/infrastructure/audio/synthVoice';

/** Настройки движка. */
/** Резервная задержка вывода, мс: браузер не сообщает — берём типичную. */
const DEFAULT_OUTPUT_LATENCY_MS = 30;

export type AudioEngineOptions = {
  /**
   * Подсказка задержки контекста.
   *
   * `interactive` — минимум задержки: для живого инструмента это важнее
   * экономии батареи.
   */
  readonly latencyHint?: AudioContextLatencyCategory;
};

/**
 * Состояние звука для интерфейса.
 *
 * «Suspended» — не ошибка, а норма браузера: контекст не может звучать без
 * жеста пользователя, и на iOS он остаётся suspended до нажатия. Человек
 * должен видеть это как подсказку, а не как поломку.
 */
export type AudioStatus = 'running' | 'suspended' | 'closed';

/** Звуковой движок. */
export type AudioEngine = {
  /** Порт звука: единственное, что приложение знает о звуке. */
  readonly port: SoundPort;
  /** Текущее время звуковых часов, мс. */
  readonly nowMs: () => number;
  /** Запустить контекст; false — если он не поднялся. */
  readonly resume: () => Promise<boolean>;
  /** Усыпить контекст: инструмент «выключен», но готов к пробуждению. */
  readonly suspend: () => Promise<void>;
  /** Остановить голос и шину и закрыть контекст. */
  readonly close: () => void;
  /** Анализатор самопрослушивания. */
  readonly analyser: AnalyserNode;
  /** Состояние звука сейчас: звучит / притих / закрыт. */
  readonly status: () => AudioStatus;
};

/**
 * Конструктор AudioContext с учётом устаревшего префикса WebKit.
 *
 * Отдельная копия от микрофонного контекста: у них разный жизненный цикл
 * (микрофон живёт минуты, воспроизведение — всю сессию), и делить один
 * модуль на два разных дела значит получить модуль, который делает и то и
 * другое.
 */
const audioContextCtor = (): typeof AudioContext | null => {
  if (typeof AudioContext !== 'undefined') return AudioContext;
  const legacy = (globalThis as unknown as {
    readonly webkitAudioContext?: typeof AudioContext;
  }).webkitAudioContext;
  return legacy ?? null;
};

/**
 * Создать звуковой движок.
 *
 * Возвращает `null`, если звука в этой среде нет: без конструктора
 * `AudioContext` (старый браузер, среда без Web Audio) приложение должно
 * продолжить работать без звука, а не упасть.
 */
export const createAudioEngine = (options?: AudioEngineOptions): AudioEngine | null => {
  const Ctor = audioContextCtor();
  if (Ctor === null) return null;

  let ctx: AudioContext;
  try {
    ctx = new Ctor({ latencyHint: options?.latencyHint ?? 'interactive' });
  } catch {
    return null;
  }

  const bank = createDefaultParamBank();
  const bus = createMasterBus(ctx, ctx.destination);

  // Уровень голоса — отдельно от шины: «сколько голоса в миксе» и «сколько
  // всего звука» — разные вещи, и их крутят разные привязки.
  const voiceMix = ctx.createGain();
  voiceMix.gain.value = bank.get('mix.voice')?.default ?? 1;
  const voice = createSynthVoice(ctx, voiceMix);
  voiceMix.connect(bus.input);

  // Перкуссия — такой же инструмент с собственным уровнем в миксе, как
  // голос: «сколько ударов в общем звуке» и «сколько голоса» крутят разные
  // привязки.
  const percussionMix = ctx.createGain();
  percussionMix.gain.value = bank.get('mix.percussion')?.default ?? 1;
  const percussion = createPercussionVoice(ctx);
  percussion.output.connect(percussionMix);
  percussionMix.connect(bus.input);

  // Бас: свой голос и свой уровень в миксе — «сколько баса» и «сколько
  // голоса» крутят разные привязки.
  // Гармония — партнёр под свистом: свой голос, свой уровень в миксе.
  const harmonyMix = ctx.createGain();
  harmonyMix.gain.value = bank.get('mix.harmony')?.default ?? 1;
  const harmony = createHarmonyVoice(ctx);
  harmony.output.connect(harmonyMix);
  harmonyMix.connect(bus.input);

  const bassMix = ctx.createGain();
  bassMix.gain.value = bank.get('mix.bass')?.default ?? 1;
  const bass = createBassVoice(ctx);
  bass.output.connect(bassMix);
  bassMix.connect(bus.input);

  /** Время рампы параметра: из банка, чтобы звук шёл так, как описано. */
  const rampMsOf = (id: ParamId): number => bank.get(id)?.rampMs ?? 0;

  /**
   * Атака и релиз голоса: время.attack/time.release, наконец, звучат.
   *
   * Параметры хранятся здесь, а не читаются из банка на каждом кадре:
   * привязка может менять их на лету, и движок обязан видеть текущее
   * значение, а не дефолт.
   */
  let attackMs = (bank.get('time.attack')?.default ?? 0.02) * 1000;
  let releaseMs = (bank.get('time.release')?.default ?? 0.15) * 1000;
  /** Последний уровень голоса: направление смены решает, атака это или релиз. */
  let lastVoiceLevel = bank.get('voice.level')?.default ?? 0;
  /** Глайд высоты: свисту 15 мс, руке можно задать плавнее. */
  let glideMs = (bank.get('voice.glide')?.default ?? 0.015) * 1000;

  const applyParam = (id: ParamId, value: number): void => {
    // Неизвестный параметр и «не число» — не ошибка движка: приложение
    // может прислать что угодно, а звук от этого не должен падать.
    if (!Number.isFinite(value)) return;
    switch (id) {
      case 'voice.pitch':
        // Глайд не короче рампы высоты: иначе быстрый трекинг свиста
        // потерялся бы в плавном ходе руки.
        voice.setPitch(value, Math.max(rampMsOf(id), glideMs));
        return;
      case 'voice.glide':
        glideMs = value * 1000;
        return;
      case 'voice.timbre':
        voice.setTimbre(value, rampMsOf(id));
        return;
      case 'voice.level':
      {
        // Огибающая: рост уровня — атака, спад — релиз. Ровно так живёт
        // нота термена: открыл громче — атака, прикрыл — релиз.
        const envelopeMs = value >= lastVoiceLevel ? attackMs : releaseMs;
        lastVoiceLevel = value;
        voice.setLevel(value, envelopeMs);
        return;
      }
        return;
      case 'time.attack':
        attackMs = value * 1000;
        return;
      case 'time.release':
        releaseMs = value * 1000;
        return;
      case 'voice.vibratoDepth':
        voice.setVibratoDepth(value, rampMsOf(id));
        return;
      case 'voice.vibratoRate':
        voice.setVibratoRate(value, rampMsOf(id));
        return;
      case 'voice.noise':
        voice.setNoise(value, rampMsOf(id));
        return;
      case 'tone.cutoff':
        voice.setCutoff(value, rampMsOf(id));
        return;
      case 'tone.resonance':
        voice.setResonance(value, rampMsOf(id));
        return;
      case 'space.pan':
        bus.setPan(value);
        return;
      case 'space.reverb':
        bus.setReverb(value);
        return;
      case 'space.width':
        bus.setWidth(value);
        return;
      case 'space.delayTime':
        bus.setDelayTime(value);
        return;
      case 'space.delayFeedback':
        bus.setDelayFeedback(value);
        return;
      case 'mix.voice':
        rampTarget(voiceMix.gain, value, rampMsOf(id), ctx.currentTime);
        return;
      case 'mix.percussion':
        rampTarget(percussionMix.gain, value, rampMsOf(id), ctx.currentTime);
        return;
      case 'mix.bass':
        rampTarget(bassMix.gain, value, rampMsOf(id), ctx.currentTime);
        return;
      case 'mix.harmony':
        rampTarget(harmonyMix.gain, value, rampMsOf(id), ctx.currentTime);
        return;
      default:
        // Параметра, который движок не умеет, не существует: приложение
        // присылает весь банк, а крутить «насыщение» пока некому.
        return;
    }
  };

  /** Нота с высотой: бас (и будущие голоса) играют по высоте, не по силе. */
  const playNote = (midi: number, durationMs: number, atMs?: number): void => {
    bass.note(midi, durationMs, atMs);
  };

  /** Гармония: отдельный голос, тише термена. */
  const playHarmony = (midi: number, durationMs: number, atMs?: number): void => {
    harmony.note(midi, durationMs, atMs);
  };

  /** Отпустить гармонию: человек перестал петь. */
  const releaseHarmony = (): void => {
    harmony.release();
  };

  /** Отпустить бас: голос пропал, держать низ больше нечего. */
  const releaseBass = (): void => {
    bass.release();
  };

  const nowMs = (): number => ctx.currentTime * 1000;

  /**
   * Задержка вывода, мс.
   *
   * Браузер сообщает её через `outputLatency` (Chrome 111+, Safari 18+);
   * старые и неполные — молчат, и тогда берётся типичное значение: без него
   * «свой звук» отмечался бы слишком рано, и микрофон успел бы принять его
   * за удар человека.
   */
  const outputLatencyMs = (): number => {
    const latency = (ctx as unknown as { readonly outputLatency?: number }).outputLatency;
    if (typeof latency === 'number' && Number.isFinite(latency) && latency > 0) {
      return latency * 1000;
    }
    return DEFAULT_OUTPUT_LATENCY_MS;
  };

  /** Состояние контекста для интерфейса. */
  const status = (): AudioStatus => {
    if (ctx.state === 'running') return 'running';
    if (ctx.state === 'closed') return 'closed';
    return 'suspended';
  };

  /** Действия звука: триггеры приходят по имени, а не через параметры. */
  const trigger = (action: ActionId, strength: number, atMs?: number): void => {
    if (action !== 'percussion.hit') return;
    // Сила бракуется так же, как значение параметра: битое событие не
    // должно ронять звук.
    if (!Number.isFinite(strength)) return;
    percussion.hit(strength, atMs);
  };

  const resume = async (): Promise<boolean> => {
    try {
      await ctx.resume();
    } catch {
      return false;
    }
    return ctx.state === 'running';
  };

  const suspend = async (): Promise<void> => {
    try {
      await ctx.suspend();
    } catch {
      /* уже усыплён — ничего страшного */
    }
  };

  const close = (): void => {
    voice.stop();
    percussion.stop();
    bass.stop();
    harmony.stop();
    bus.stop();
    void ctx.close().catch(() => {
      /* уже закрыт */
    });
  };

  return {
    port: { nowMs, applyParam, trigger, playNote, playHarmony, releaseHarmony, releaseBass, outputLatencyMs },
    nowMs,
    resume,
    suspend,
    close,
    analyser: bus.analyser,
    status,
  };
};
