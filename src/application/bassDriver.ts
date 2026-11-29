/**
 * Бас, который ведёт за человеком.
 *
 * Что делает:
 *  - следит за голосом и ждёт, пока нота устоится (как гармония);
 *  - берёт из неё КОРЕНЬ (октава ниже, в диапазоне баса) и держит его
 *    длинной нотой — «гудок», на котором стоит всё;
 *  - отпускает ноту, когда человек замолчал.
 *
 * Пулс лупа (доли по сетке) — отдельная история: он берёт тот же корень
 * (`rootMidi()`), поэтому аккомпанемент уезжает в тональность голоса.
 */

import { AUDIBLE_LEVEL, QUIET_LEVEL, STABLE_MS, isStableNote } from '~/domain/harmony/harmony';
import { bassRootFor } from '~/domain/bass/follow';
import type { SoundPort } from '~/domain/params/types';
import { VOICE_LEVEL_CHANNEL } from '~/application/voiceLevel';

/** Состояние баса: чем он сейчас держит низ. */
export type BassState = {
  /** Опорная нота баса, MIDI; null — бас молчит. */
  readonly rootMidi: number | null;
  /** Нота дрона, MIDI; null — дрона нет. */
  readonly droneMidi: number | null;
};

/** Драйвер баса. */
export type BassDriver = {
  /** Сообщить состояние голоса. */
  readonly update: (
    note: { readonly midi: number } | null,
    channels: ReadonlyMap<string, number>,
    tsMs: number,
  ) => void;
  /** Отпустить бас (источник выключен, голос пропал). */
  readonly release: () => void;
  /** Текущий корень: его берёт пульс лупа. */
  readonly rootMidi: () => number | null;
  readonly state: () => BassState;
};

/** Порт звука: всё, что нужно басу. */
export type BassPort = Pick<SoundPort, 'playNote' | 'releaseBass'>;

/** Длительность ноты дрона, мс: держится, пока человек поёт. */
const DRONE_NOTE_MS = 2500;

/** Как часто дрон подтверждается, мс: он не должен умолкать. */
const DRONE_REFRESH_MS = 2000;

/** Создать драйвер баса. Молчит до первого `update`. */
export const createBassDriver = (deps: {
  readonly port: BassPort;
  readonly levelChannel?: string;
}): BassDriver => {
  const levelChannel = deps.levelChannel ?? VOICE_LEVEL_CHANNEL;

  let lastMidi: number | null = null;
  let stableSinceMs: number | null = null;
  let rootMidi: number | null = null;
  let droneMidi: number | null = null;
  let lastDroneMs = Number.NEGATIVE_INFINITY;

  const release = (): void => {
    if (droneMidi !== null) deps.port.releaseBass();
    droneMidi = null;
    rootMidi = null;
  };

  const update = (
    note: { readonly midi: number } | null,
    channels: ReadonlyMap<string, number>,
    tsMs: number,
  ): void => {
    const level = channels.get(levelChannel) ?? 0;
    if (note === null || !Number.isFinite(level) || level < QUIET_LEVEL) {
      release();
      lastMidi = null;
      stableSinceMs = null;
      return;
    }
    if (!Number.isFinite(tsMs)) return;
    if (level < AUDIBLE_LEVEL) return;

    if (!isStableNote(lastMidi, note.midi)) {
      lastMidi = note.midi;
      stableSinceMs = tsMs;
      return;
    }
    if (stableSinceMs === null) stableSinceMs = tsMs;
    if (tsMs - stableSinceMs < STABLE_MS) return;

    const root = bassRootFor(note.midi);
    if (root === null) return;
    rootMidi = root;

    // Дрон: пока та же высота — та же нота, только подтверждаем её, чтобы
    // дрон не кончился. Сменилась высота — новая нота.
    if (root !== droneMidi || tsMs - lastDroneMs >= DRONE_REFRESH_MS) {
      deps.port.playNote(root, DRONE_NOTE_MS, tsMs);
      droneMidi = root;
      lastDroneMs = tsMs;
    }
  };

  return {
    update,
    release,
    rootMidi: (): number | null => rootMidi,
    state: (): BassState => ({ rootMidi, droneMidi }),
  };
};
