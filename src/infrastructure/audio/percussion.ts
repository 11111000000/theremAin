/**
 * Перкуссия: голос удара.
 *
 * Удар — это короткое событие, а не «параметр, который включили»: у него
 * есть момент, сила и затухание. Поэтому у перкуссии свой интерфейс —
 * `hit(strength, atMs)`, а не `setParam`. Момент приходит в мс аудио-часов
 * сценария: только по этим часам удар попадает в сетку, а не «примерно»
 * (docs/POSTANOVKA.md §7.3).
 *
 * Звук — «мембрана + шум»: синус с падением частоты даёт тело удара,
 * полосовой шум — щелчок атаки. Оба слоя живут в одном усилителе удара и
 * уходят на общий выход перкуссии (docs/POSTANOVKA.md §9.1, PercussionBus).
 */

import { rampTarget } from '~/infrastructure/audio/ramp';

/** Голос перкуссии. */
export type PercussionVoice = {
  /** Выход перкуссии: уровень задаёт `mix.percussion` в движке. */
  readonly output: GainNode;
  /**
   * Удар.
   *
   * @param strength сила, 0…1: масштабирует и атаку, и затухание
   * @param atMs     момент удара в мс аудио-часов; без значения — сейчас
   */
  readonly hit: (strength: number, atMs?: number) => void;
  /** Остановить шумовой буфер и разъединить выход. */
  readonly stop: () => void;
};

/** Частота мембраны в начале удара, Гц. */
const MEMBRANE_START_HZ = 180;

/** Частота мембраны к концу удара, Гц: падение даёт «бум». */
const MEMBRANE_END_HZ = 55;

/** Постоянная времени падения частоты мембраны, с. */
const MEMBRANE_PITCH_TIME_CONSTANT_S = 0.03;

/** Атака удара, с: короче — уже щелчок, а не удар. */
const ATTACK_S = 0.002;

/** Постоянная времени затухания мембраны, с. */
const MEMBRANE_DECAY_TIME_CONSTANT_S = 0.06;

/** Центр полосы шума атаки, Гц. */
const NOISE_CENTER_HZ = 1800;

/** Добротность полосы шума: широкая полоса — «щелчок», узкая — «звон». */
const NOISE_Q = 0.8;

/** Постоянная времени затухания шума, с. */
const NOISE_DECAY_TIME_CONSTANT_S = 0.02;

/** Хвост удара, с: к этому моменту слои уже тихие, источник можно стопить. */
const HIT_TAIL_S = 0.3;

/** Длина общего буфера шума, с: хватает на хвост без повтора. */
const NOISE_BUFFER_SECONDS = 1;

/** Сила удара ниже этого — тишина: узлы не создаются вовсе. */
const MIN_STRENGTH = 0;

/** Сила удара — шкала 0…1. */
const MAX_STRENGTH = 1;

/**
 * Создать голос перкуссии.
 *
 * Выход не подключается к шине: куда играет перкуссия, решает движок
 * (уровень `mix.percussion` — его забота), а не сам голос.
 */
export const createPercussionVoice = (ctx: AudioContext): PercussionVoice => {
  const output = ctx.createGain();

  // Буфер один на все удары: содержимое не меняется, а копировать секунду
  // шума на каждый удар — расточительно.
  const noiseBuffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * NOISE_BUFFER_SECONDS), ctx.sampleRate);
  const noiseData = noiseBuffer.getChannelData(0);
  for (let i = 0; i < noiseData.length; i += 1) {
    noiseData[i] = Math.random() * 2 - 1;
  }

  const alive = new Set<AudioScheduledSourceNode>();

  /** Убрать отзвучавшие источники: узлы не должны копиться (FR: 20 минут). */
  const cleanup = (source: AudioScheduledSourceNode): void => {
    source.onended = null;
    alive.delete(source);
    source.disconnect();
  };

  const hit = (strength: number, atMs?: number): void => {
    const level = Number.isFinite(strength)
      ? Math.min(MAX_STRENGTH, Math.max(MIN_STRENGTH, strength))
      : MIN_STRENGTH;
    if (level <= MIN_STRENGTH) return;

    // Удар в прошлое — это удар сейчас: Web Audio и так сыграл бы его
    // немедленно, а явный кламп удерживает огибающую в будущем.
    const when = atMs === undefined ? ctx.currentTime : Math.max(atMs / 1000, ctx.currentTime);
    const at = Math.max(when, ctx.currentTime);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(MIN_STRENGTH, at);
    gain.gain.linearRampToValueAtTime(level, at + ATTACK_S);
    gain.gain.setTargetAtTime(MIN_STRENGTH, at + ATTACK_S, MEMBRANE_DECAY_TIME_CONSTANT_S);
    gain.connect(output);

    // Мембрана: синус с падением частоты.
    const membrane = ctx.createOscillator();
    membrane.type = 'sine';
    membrane.frequency.setValueAtTime(MEMBRANE_START_HZ, at);
    rampTarget(membrane.frequency, MEMBRANE_END_HZ, MEMBRANE_PITCH_TIME_CONSTANT_S * 1000, at);
    membrane.connect(gain);
    membrane.start(at);
    membrane.stop(at + HIT_TAIL_S);

    // Шум атаки: короткий щелчок поверх тела.
    const noise = ctx.createBufferSource();
    noise.buffer = noiseBuffer;
    const noiseFilter = ctx.createBiquadFilter();
    noiseFilter.type = 'bandpass';
    noiseFilter.frequency.value = NOISE_CENTER_HZ;
    noiseFilter.Q.value = NOISE_Q;
    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(MIN_STRENGTH, at);
    noiseGain.gain.linearRampToValueAtTime(level, at + ATTACK_S);
    noiseGain.gain.setTargetAtTime(MIN_STRENGTH, at + ATTACK_S, NOISE_DECAY_TIME_CONSTANT_S);
    noise.connect(noiseFilter);
    noiseFilter.connect(noiseGain);
    noiseGain.connect(output);
    noise.start(at);
    noise.stop(at + HIT_TAIL_S);

    // Отзвучавший удар разбирает и свои усилители: они больше не участвуют
    // в графе, и держать их подключёнными — копить память.
    alive.add(membrane);
    membrane.onended = () => {
      cleanup(membrane);
      gain.disconnect();
    };
    alive.add(noise);
    noise.onended = () => {
      cleanup(noise);
      noiseGain.disconnect();
      noiseFilter.disconnect();
    };
  };

  const stop = (): void => {
    const now = ctx.currentTime;
    for (const source of [...alive]) {
      source.onended = null;
      source.stop(now);
      source.disconnect();
      alive.delete(source);
    }
    output.disconnect();
  };

  return { output, hit, stop };
};
