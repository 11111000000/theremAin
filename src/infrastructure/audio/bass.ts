/**
 * Голос баса: один простой тон с фильтром (M3+, BackingBus по §9.1).
 *
 * Бас — не второй голос термена: это пила через низкий фильтр с коротким
 * затуханием. Сложность здесь была бы лишней — бас играет пульс под лупом,
 * и всё, что он делает, это держит низ.
 *
 * Нота приходит в мс аудио-часов: тот же счётчик, что у сетки и у
 * перкуссии, иначе бас «уплыл» бы относительно ударов.
 */

import { midiToHz } from '~/domain/audio/noteMath';
import { rampTarget } from '~/infrastructure/audio/ramp';

/** Голос баса. */
export type BassVoice = {
  /** Выход баса: уровень задаёт `mix.bass` в движке. */
  readonly output: GainNode;
  /**
   * Сыграть ноту.
   *
   * @param midi       высота в MIDI
   * @param durationMs длительность в мс
   * @param atMs       момент звучания в мс аудио-часов; без значения — сейчас
   */
  readonly note: (midi: number, durationMs: number, atMs?: number) => void;
  /** Отпустить текущую ноту плавно: человек перестал петь. */
  readonly release: () => void;
  /** Остановить живые источники и разъединить выход. */
  readonly stop: () => void;
};

/** Частота среза фильтра баса, Гц: ниже — бас превращается в гул. */
const BASS_CUTOFF_HZ = 320;

/** Добротность фильтра баса: лёгкий резонанс, без «пика». */
const BASS_RESONANCE = 1;

/** Уровень одной ноты: общий уровень задаёт `mix.bass`. */
const BASS_NOTE_LEVEL = 0.35;

/** Атака ноты, с: мгновенная, но не щелчок. */
const BASS_ATTACK_S = 0.01;

/** Постоянная времени затухания после конца ноты, с. */
const BASS_RELEASE_TIME_CONSTANT_S = 0.06;

/** Время глиссандо к основной высоте, с: микроскрип вниз, живой бас. */
const BASS_GLIDE_S = 0.03;

/** Насколько выше основной тона стартует глиссандо (коэффициент). */
const BASS_GLIDE_RATIO = 1.01;

/** Хвост ноты после её длительности, с: освобождение источника. */
const BASS_TAIL_S = 0.3;

/** Создать голос баса. */
export const createBassVoice = (ctx: AudioContext): BassVoice => {
  const output = ctx.createGain();
  const alive = new Set<AudioScheduledSourceNode>();
  /** Усилитель живой ноты: по нему нота отпускается плавно. */
  let currentGain: GainNode | null = null;

  const note = (midi: number, durationMs: number, atMs?: number): void => {
    if (!Number.isFinite(midi) || !Number.isFinite(durationMs)) return;
    if (durationMs <= 0) return;

    const when = atMs === undefined ? ctx.currentTime : Math.max(atMs / 1000, ctx.currentTime);
    const at = Math.max(when, ctx.currentTime);
    const hz = midiToHz(midi);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(BASS_NOTE_LEVEL, at + BASS_ATTACK_S);
    rampTarget(gain.gain, 0, BASS_RELEASE_TIME_CONSTANT_S * 3000, at + durationMs / 1000);
    gain.connect(output);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = BASS_CUTOFF_HZ;
    filter.Q.value = BASS_RESONANCE;
    filter.connect(gain);

    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(hz * BASS_GLIDE_RATIO, at);
    osc.frequency.linearRampToValueAtTime(hz, at + BASS_GLIDE_S);
    osc.connect(filter);

    osc.start(at);
    osc.stop(at + durationMs / 1000 + BASS_TAIL_S);

    alive.add(osc);
    currentGain = gain;
    osc.onended = () => {
      alive.delete(osc);
      osc.disconnect();
      filter.disconnect();
      gain.disconnect();
    };
  };

  const release = (): void => {
    if (currentGain === null) return;
    // Отпускание — экспоненциальное: бас уходит, а не обрывается.
    rampTarget(currentGain.gain, 0, BASS_RELEASE_TIME_CONSTANT_S * 3000, ctx.currentTime);
    currentGain = null;
  };

  const stop = (): void => {
    const now = ctx.currentTime;
    for (const source of [...alive]) {
      source.onended = null;
      source.stop(now);
      source.disconnect();
    }
    alive.clear();
    output.disconnect();
  };

  return { output, note, release, stop };
};
