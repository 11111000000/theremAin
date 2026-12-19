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

/** Рисунок арпеджио: вверх, вниз или маятником. */
export type ArpPattern = 'up' | 'down' | 'pingpong';

/** Индекс ноты аккорда на шаге step: чистая функция рисунка. */
export const arpIndex = (pattern: ArpPattern, step: number, len: number): number => {
  if (len <= 0) return 0;
  if (len === 1) return 0;
  if (pattern === 'down') return len - 1 - (step % len);
  if (pattern === 'pingpong') {
    const period = len * 2 - 2;
    const i = step % period;
    return i < len ? i : period - i;
  }
  return step % len;
};

export type ChordsArp = {
  /** Включить/выключить арпеджио. */
  readonly setEnabled: (on: boolean) => void;
  /** Сменить аккорд: арпеджио начинается с корня. */
  readonly setChord: (notes: readonly number[] | null) => void;
  /** Сменить рисунок и получить его название (↑ / ↓ / ↕). */
  readonly cyclePattern: () => ArpPattern;
  /** Сжатие левой руки: арпеджио звучит только в сжатом состоянии. */
  readonly setGate: (open: boolean) => void;
  /** Сколько долей шагать: 3 — трезвучие, 6 — с октавой вверх. */
  readonly setSteps: (steps: number) => void;
  readonly state: () => {
    readonly enabled: boolean;
    readonly chord: readonly number[] | null;
    readonly pattern: ArpPattern;
    readonly steps: number;
  };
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
  let pattern: ArpPattern = 'up';
  let steps = 3;
  let gate = false;
  let timer: ReturnType<typeof setInterval> | null = null;

  const tick = (): void => {
    if (!enabled || !gate || chord === null || chord.length === 0) return;
    // Доли 6 — трезвучие плюс октава вверх: круг шире.
    const tones = steps >= 6
      ? [...chord, ...chord.map((midi) => midi + 12)]
      : chord;
    const midi = tones[arpIndex(pattern, step, tones.length)];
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
    cyclePattern: () => {
      pattern = pattern === 'up' ? 'down' : pattern === 'down' ? 'pingpong' : 'up';
      return pattern;
    },
    setGate: (open) => {
      gate = open;
    },
    setSteps: (count) => {
      steps = count >= 6 ? 6 : 3;
    },
    state: () => ({ enabled, chord, pattern, steps }),
  };
};
