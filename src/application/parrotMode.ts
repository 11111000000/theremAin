/**
 * Режим «Повторяй» (parrot): эталон → попытка → отчёт (FR-06, FR-09).
 *
 * Цикл попытки:
 *   1. **Демонстрация** — приложение играет фразу по сетке (через порт,
 *      аудио-часы): игрок слушает.
 *   2. **Повтор** — игрок стучит; удары приходят из сессии
 *      (`handleHit`), их времена — аудио-часы, те же, что и у эталона.
 *   3. **Отчёт** — домен (`gradeAttempt`) сводит попытку с эталоном:
 *      совпавшие доли, точность, сдан ли порог 80 %.
 *
 * Хитро здесь только одно: сессия доставляет режиму КАЖДЫЙ удар
 * перкуссии, включая удары самой демонстрации. Но демонстрация звучит в
 * фазе `demo`, где handleHit молчит, — петля «услышал себя и засчитал»
 * разорвана фазой, а не фильтрацией по громкости.
 */

import type { SoundPort } from '~/domain/params/types';
import type { GridSpec } from '~/domain/grid/types';
import { stepDurationMs } from '~/domain/grid/quantize';
import { PHRASE_BEATS, generatePhrase, gradeAttempt } from '~/domain/parrot/phrase';
import type { AttemptReport, Phrase } from '~/domain/parrot/phrase';
import { DEFAULT_GRID } from '~/domain/pattern/loop';
import { createStepScheduler } from '~/infrastructure/audio/scheduler';
import type { StepScheduler } from '~/infrastructure/audio/scheduler';

/** Фаза попытки. */
export type ParrotPhase = 'idle' | 'demo' | 'listen' | 'done';

/** Состояние режима: всё, что нужно панели, и ничего лишнего. */
export type ParrotState = {
  readonly phase: ParrotPhase;
  /** Эталон текущей попытки; в idle — null. */
  readonly phrase: Phrase | null;
  /** Номер попытки с момента создания режима. */
  readonly round: number;
  /** Отчёт последней попытки; в demo/listen — null. */
  readonly report: AttemptReport | null;
};

/** Фабрика планировщика окон — как у лупа: таймеры внедряются. */
export type ParrotSchedulerFactory = (options: {
  readonly nowMs: () => number;
  readonly onWindow: (fromMs: number, toMs: number) => void;
}) => StepScheduler;

/** Запас после последнего удара демонстрации, мс. */
const DEMO_TAIL_MS = 500;

/** Хвост после последней доли повтора, мс: попытка закрывается чуть позже. */
const LISTEN_TAIL_MS = 1000;

/** Сила эталонных ударов: демонстрация — не форте. */
const DEMO_STRENGTH = 0.9;

/** Создать режим. Он не играет ничего до первого `start()`. */
export const createParrotMode = (deps: {
  readonly port: SoundPort;
  readonly grid?: GridSpec;
  readonly createScheduler?: ParrotSchedulerFactory;
}): ParrotMode => {
  const grid = deps.grid ?? DEFAULT_GRID;
  const createScheduler = deps.createScheduler ?? createStepScheduler;

  let phase: ParrotPhase = 'idle';
  let phrase: Phrase | null = null;
  let round = 0;
  let report: AttemptReport | null = null;

  let demoStartMs = 0;
  let demoEndMs = 0;
  let listenStartMs = 0;
  let listenEndMs = 0;
  let listenHits: number[] = [];

  const listeners = new Set<(state: ParrotState) => void>();

  const publish = (): void => {
    const state: ParrotState = { phase, phrase, round, report };
    for (const listener of [...listeners]) listener(state);
  };

  const stepMs = stepDurationMs(grid);
  /** Длительность фразы: 8 долей по 4 шага. */
  const phraseMs = PHRASE_BEATS * 4 * stepMs;

  const scheduler = createScheduler({
    nowMs: () => deps.port.nowMs(),
    onWindow: (fromMs, toMs) => {
      if (phase === 'demo' && phrase !== null) {
        // Эталонные удары планируются на будущее аудио-время: сетка не
        // «дрожит» от момента пробуждения таймера.
        for (const step of phrase.steps) {
          const timeMs = demoStartMs + step * stepMs;
          if (timeMs >= fromMs && timeMs < toMs) {
            deps.port.trigger('percussion.hit', DEMO_STRENGTH, timeMs);
          }
        }
        if (toMs >= demoEndMs) {
          // Фраза отыграна: слово игроку.
          phase = 'listen';
          // Окно повтора — длиной с фразу: игрок повторяет её целиком,
          // а не первые полторы секунды. Хвост — на последний отставший удар.
          listenStartMs = demoEndMs;
          listenEndMs = demoEndMs + phraseMs + LISTEN_TAIL_MS;
          listenHits = [];
          publish();
        }
        return;
      }
      if (phase === 'listen' && fromMs >= listenEndMs) {
        finalize();
      }
    },
  });

  const finalize = (): void => {
    if (phase !== 'listen' || phrase === null) return;
    report = gradeAttempt(phrase, grid, listenStartMs, listenHits);
    phase = 'done';
    scheduler.stop();
    publish();
  };

  return {
    start: () => {
      round += 1;
      report = null;
      phrase = generatePhrase(Math.trunc(deps.port.nowMs()) + round);
      demoStartMs = deps.port.nowMs();
      demoEndMs = demoStartMs + phraseMs + DEMO_TAIL_MS;
      phase = 'demo';
      scheduler.start();
      publish();
    },

    stop: () => {
      phase = 'idle';
      scheduler.stop();
      publish();
    },

    handleHit: (timeMs, _strength) => {
      if (phase !== 'listen') return;
      if (!Number.isFinite(timeMs)) return;
      // Удар после конца попытки закрывает её: опоздание — это часть
      // отчёта, а не бесконечное «ещё чуть-чуть».
      if (timeMs > listenEndMs) {
        finalize();
        return;
      }
      listenHits = [...listenHits, timeMs];
      if (listenHits.length >= (phrase?.steps.length ?? 0)) {
        finalize();
      }
    },

    state: (): ParrotState => ({ phase, phrase, round, report }),

    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
};

export type ParrotMode = {
  readonly start: () => void;
  readonly stop: () => void;
  readonly handleHit: (timeMs: number, strength: number) => void;
  readonly state: () => ParrotState;
  readonly subscribe: (listener: (state: ParrotState) => void) => () => void;
};
