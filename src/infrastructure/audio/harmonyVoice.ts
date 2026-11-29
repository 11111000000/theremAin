/**
 * Голос гармонии: тихий партнёр под свистом.
 *
 * Отличие от голоса баса — в намерении: бас держит низ короткими нотами,
 * гармония ТЯНЕТ одну ноту, пока человек поёт, и отпускает её, когда он
 * замолчал. Поэтому у голоса есть явный `release()` — «хватит, отпусти» —
 * иначе нота висела бы после последнего звука.
 *
 * Тембр — треугольник через мягкий фильтр: он не перетягивает внимание на
 * себя и не спорит со свистом, а лишь добавляет к нему опору.
 */

import { midiToHz } from '~/domain/audio/noteMath';
import { rampTarget } from '~/infrastructure/audio/ramp';

/** Голос гармонии. */
export type HarmonyVoice = {
  /** Выход гармонии: уровень задаёт `mix.harmony` в движке. */
  readonly output: GainNode;
  /**
   * Сыграть ноту.
   *
   * @param midi       высота в MIDI
   * @param durationMs длительность в мс
   * @param atMs       момент звучания в мс аудио-часов; без значения — сейчас
   */
  readonly note: (midi: number, durationMs: number, atMs?: number) => void;
  /** Отпустить текущую ноту плавно (человек замолчал). */
  readonly release: () => void;
  /** Остановить всё и разъединить выход. */
  readonly stop: () => void;
};

/** Частота среза фильтра гармонии, Гц: мягко, без призвуков. */
const HARMONY_CUTOFF_HZ = 1400;

/** Добротность фильтра: без резонанса, ровный тёплый тон. */
const HARMONY_RESONANCE = 0.4;

/** Уровень одной ноты гармонии: она тише голоса — партнёр, не солист. */
const HARMONY_NOTE_LEVEL = 0.22;

/** Атака ноты, с: мягкий вход, без щелчка. */
const HARMONY_ATTACK_S = 0.06;

/** Время отпускания ноты, с: гармония исчезает, а не обрывается. */
const HARMONY_RELEASE_S = 0.25;

/** Хвост ноты после её длительности, с: освобождение источника. */
const HARMONY_TAIL_S = 0.4;

/** Создать голос гармонии. */
export const createHarmonyVoice = (ctx: AudioContext): HarmonyVoice => {
  const output = ctx.createGain();
  const alive = new Set<AudioScheduledSourceNode>();
  /** Усилитель текущей ноты: по нему нота отпускается плавно. */
  let currentGain: GainNode | null = null;
  let currentSource: AudioScheduledSourceNode | null = null;

  const release = (): void => {
    if (currentGain === null) return;
    const now = ctx.currentTime;
    // Отпускание — экспоненциальное: гармония «уходит», а не выключается.
    rampTarget(currentGain.gain, 0, HARMONY_RELEASE_S * 3000, now);
    currentGain = null;
    currentSource = null;
  };

  const note = (midi: number, durationMs: number, atMs?: number): void => {
    if (!Number.isFinite(midi) || !Number.isFinite(durationMs)) return;
    if (durationMs <= 0) return;

    // Новая нота вытесняет прежнюю: две гармонии разной высоты звучали бы
    // вразнобой.
    release();

    const when = atMs === undefined ? ctx.currentTime : Math.max(atMs / 1000, ctx.currentTime);
    const at = Math.max(when, ctx.currentTime);
    const hz = midiToHz(midi);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(HARMONY_NOTE_LEVEL, at + HARMONY_ATTACK_S);
    gain.connect(output);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = HARMONY_CUTOFF_HZ;
    filter.Q.value = HARMONY_RESONANCE;
    filter.connect(gain);

    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(hz, at);
    osc.connect(filter);

    osc.start(at);
    osc.stop(at + durationMs / 1000 + HARMONY_TAIL_S);

    currentGain = gain;
    currentSource = osc;

    alive.add(osc);
    osc.onended = () => {
      alive.delete(osc);
      if (currentSource === osc) {
        currentSource = null;
        currentGain = null;
      }
      osc.disconnect();
      filter.disconnect();
      gain.disconnect();
    };
  };

  const stop = (): void => {
    const now = ctx.currentTime;
    for (const source of [...alive]) {
      source.onended = null;
      source.stop(now);
      source.disconnect();
    }
    alive.clear();
    currentGain = null;
    currentSource = null;
    output.disconnect();
  };

  return { output, note, release, stop };
};
