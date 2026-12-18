/**
 * Арпеджио аккордов: подыгрывание по кругу тонов выбранного аккорда.
 *
 * Правила музыки — в домене (scaleChords), здесь только оркестровка:
 * держать выбранный аккорд и шагать по его тонам голосом гармонии.
 * Таймер — setInterval с шагом в 280 мс: арпеджио — фон, а не ритм,
 * луп-точасность ему не нужна. Голос замолкает вместе с режимом.
 */

import type { SoundPort } from '~/domain/params/types';

/** Порт: арпеджио говорит только голосом гармонии. */
export type ChordsArpPort = Pick<SoundPort, 'playHarmony' | 'releaseHarmony'>;

export type ChordsArp = {
  /** Включить/выключить арпеджио. */
  readonly setEnabled: (on: boolean) => void;
  /** Сменить аккорд: арпеджио начинается с корня. */
  readonly setChord: (notes: readonly number[] | null) => void;
  readonly state: () => { readonly enabled: boolean; readonly chord: readonly number[] | null };
};

/** Создать драйвер арпеджио. Молчит до первого setEnabled(true). */
export const createChordsArp = (deps: {
  readonly port: ChordsArpPort;
  /** Шаг арпеджио, мс: одна нота круга. */
  readonly stepMs?: number;
  /** Длительность ноты, мс: чуть больше шага — легато. */
  readonly noteMs?: number;
}): ChordsArp => {
  const stepMs = deps.stepMs ?? 280;
  const noteMs = deps.noteMs ?? 300;

  let enabled = false;
  let chord: readonly number[] | null = null;
  let chordKey = '';
  let step = 0;
  let timer: ReturnType<typeof setInterval> | null = null;

  const tick = (): void => {
    if (!enabled || chord === null || chord.length === 0) return;
    const midi = chord[step % chord.length];
    if (midi === undefined) return;
    deps.port.playHarmony(midi, noteMs);
    step += 1;
  };

  const stop = (): void => {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
    deps.port.releaseHarmony();
  };

  return {
    setEnabled: (on) => {
      if (on === enabled) return;
      enabled = on;
      if (on) {
        step = 0;
        tick();
        timer = setInterval(tick, stepMs);
      } else {
        stop();
      }
    },
    setChord: (notes) => {
      const key = notes === null ? '' : notes.join(',');
      if (key === chordKey) return;
      chord = notes;
      chordKey = key;
      step = 0;
    },
    state: () => ({ enabled, chord }),
  };
};
