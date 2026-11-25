/**
 * Планировщик шагов: смотрит вперёд по аудио-часам.
 *
 * Сетка не должна «дрожать» (docs/POSTANOVKA.md §9.1): события планируются
 * на будущее `AudioContext.currentTime`, а не на момент, когда таймер
 * проснулся. Планировщик каждые 25 мс спрашивает у владельца окно
 * [from, to) и отдаёт его заполнять: владелец (сессия) знает паттерн, а
 * здесь известно только время.
 *
 * Часы — только аудио: `setInterval` задаёт лишь ритм опроса, а «когда
 * играть» решает `nowMs()` из звукового контекста.
 */

/** Как часто смотреть вперёд, мс. */
const LOOKAHEAD_INTERVAL_MS = 25;

/** Как далеко планировать, мс. */
const SCHEDULE_HORIZON_MS = 120;

/** Планировщик шагов. */
export type StepScheduler = {
  /** Начать опрос окон. Повторный старт — пустой номер. */
  readonly start: () => void;
  /** Остановить опрос; следующий старт начнёт с чистого окна. */
  readonly stop: () => void;
};

/** Настройки планировщика. */
export type StepSchedulerOptions = {
  /** Аудио-часы сценария, мс. */
  readonly nowMs: () => number;
  /** Как часто смотреть вперёд, мс. */
  readonly intervalMs?: number;
  /** Как далеко планировать, мс. */
  readonly horizonMs?: number;
  /** Заполнить окно [fromMs, toMs) звуком. */
  readonly onWindow: (fromMs: number, toMs: number) => void;
};

/** Создать планировщик. Он не запущен: старт — отдельным вызовом. */
export const createStepScheduler = (options: StepSchedulerOptions): StepScheduler => {
  const intervalMs = options.intervalMs ?? LOOKAHEAD_INTERVAL_MS;
  const horizonMs = options.horizonMs ?? SCHEDULE_HORIZON_MS;

  let timer: ReturnType<typeof setInterval> | null = null;
  /** До куда уже запланировано; null — планировщик ещё не работал. */
  let scheduledToMs: number | null = null;

  const tick = (): void => {
    const now = options.nowMs();
    if (!Number.isFinite(now)) return;

    // Пропущенное время не догоняется: очередь «прошлых» ударов звучала бы
    // залпом. Опоздавшие шаги пропускаются, цикл продолжается с «сейчас».
    const from = scheduledToMs === null ? now : Math.max(scheduledToMs, now);
    const to = now + horizonMs;
    if (to <= from) return;

    options.onWindow(from, to);
    scheduledToMs = to;
  };

  return {
    start: () => {
      if (timer !== null) return;
      scheduledToMs = null;
      // Первый тик — сразу: окно заполняется до того, как пройдёт первый
      // интервал, иначе старт лупа опаздывал бы на 25 мс.
      tick();
      timer = setInterval(tick, intervalMs);
    },
    stop: () => {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
      scheduledToMs = null;
    },
  };
};
