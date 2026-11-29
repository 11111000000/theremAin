/**
 * Калибровка высоты под голос: «свисти от низкой ноты к высокой».
 *
 * Смысл калибровки — сузить инструмент до диапазона, который человек
 * реально выдаёт: иначе свист на краю «всех возможных тонов» еле
 * достаётся, а середина всё равно звучит. Диапазон сужается в трёх местах
 * сразу (трекер, шкала оси, параметр голоса) — иначе ось и параметр
 * разъедутся, а инструмент будет врать.
 *
 * Как и остальные компоненты: `calibrationView` — чистая функция
 * (тестируется без DOM), `createCalibration` — DOM и сбор замеров.
 */

import type { Session } from '~/application/session';
import { midiToHz } from '~/domain/audio/noteMath';
import { estimatePitchRange } from '~/domain/audio/calibration';
import type { PitchRange } from '~/domain/audio/calibration';
import { clearPitchRange, savePitchRange } from '~/application/calibration';

/** Сколько секунд идёт замер, с. */
export const CALIBRATION_SECONDS = 8;

/** Фаза калибровки. */
export type CalibrationPhase = 'idle' | 'collecting' | 'result';

/** Состояние, из которого получается представление. */
export type CalibrationState = {
  readonly phase: CalibrationPhase;
  /** Замеров собрано. */
  readonly samples: number;
  /** Прошло времени сбора, мс. */
  readonly elapsedMs: number;
  /** Оценка диапазона (есть в фазе result). */
  readonly range: PitchRange | null;
  /** Текущий калиброванный диапазон (из хранилища). */
  readonly currentRange: PitchRange | null;
  /** Идёт ли сессия (микрофон включён). */
  readonly micOn: boolean;
};

/** Представление калибровки. */
export type CalibrationView = {
  readonly statusText: string;
  /** Подпись основной кнопки. */
  readonly buttonText: string;
  /** Подпись второй кнопки; null — второй кнопки нет. */
  readonly secondaryText: string | null;
  /** Что делает основная кнопка. */
  readonly action: 'start' | 'apply' | 'reset' | null;
  /** Прогресс сбора, 0…1. */
  readonly progress: number;
};

export const calibrationView = (state: CalibrationState): CalibrationView => {
  if (state.phase === 'collecting') {
    const left = Math.max(CALIBRATION_SECONDS - state.elapsedMs / 1000, 0);
    return {
      statusText: state.micOn
        ? `Свистите спокойно от низкой ноты к высокой · осталось ${Math.ceil(left)} с`
        : 'Включите микрофон — без него нечего измерять',
      buttonText: 'Отменить',
      secondaryText: null,
      action: null,
      progress: Math.min(state.elapsedMs / (CALIBRATION_SECONDS * 1000), 1),
    };
  }

  if (state.phase === 'result') {
    const range = state.range;
    return {
      statusText: range === null
        ? 'Замеров не хватило — попробуйте ещё раз, ближе к микрофону'
        : `Новый диапазон: ${range.minHz}…${range.maxHz} Гц`,
      buttonText: 'Применить и перезагрузить',
      secondaryText: 'Отмена',
      action: 'apply',
      progress: 1,
    };
  }

  // idle: либо калиброваны, либо нет.
  if (state.currentRange !== null) {
    return {
      statusText: `Диапазон высоты: ${state.currentRange.minHz}…${state.currentRange.maxHz} Гц (калибровано)`,
      buttonText: 'Откалибровать заново',
      secondaryText: 'Сбросить калибровку',
      action: 'start',
      progress: 0,
    };
  }

  return {
    statusText: 'Диапазон по умолчанию: 150…2500 Гц. Сузьте его под свой голос.',
    buttonText: 'Калибровать высоту',
    secondaryText: null,
    action: 'start',
    progress: 0,
  };
};

export type CalibrationOptions = {
  readonly session: Session;
  /** Калиброванный диапазон, если он уже есть. */
  readonly currentRange: PitchRange | null;
};

export type Calibration = {
  readonly element: HTMLElement;
  readonly destroy: () => void;
};

/** Создать панель калибровки. */
export const createCalibration = (options: CalibrationOptions): Calibration => {
  const { session } = options;

  let phase: CalibrationPhase = 'idle';
  let samples: number[] = [];
  let elapsedMs = 0;
  let range: PitchRange | null = null;
  let currentRange = options.currentRange;
  let frameHandle: number | null = null;
  let startedAtMs = 0;

  const root = document.createElement('div');
  root.className = 'calibration';
  const status = document.createElement('div');
  status.className = 'calibration__status';
  const progress = document.createElement('progress');
  progress.className = 'calibration__progress';
  progress.max = 1;
  const button = document.createElement('button');
  button.className = 'bindings__button';
  button.type = 'button';
  const secondary = document.createElement('button');
  secondary.className = 'bindings__button';
  secondary.type = 'button';
  root.append(status, progress, button, secondary);

  const stopCollecting = (): void => {
    if (frameHandle !== null) {
      cancelAnimationFrame(frameHandle);
      frameHandle = null;
    }
  };

  const collect = (): void => {
    frameHandle = requestAnimationFrame(collect);
    elapsedMs = performance.now() - startedAtMs;

    // Нота — сглаженная высота микрофона; null означает «высоты сейчас нет»,
    // и такой кадр в замеры не попадает.
    const note = session.state().note;
    if (note !== null) {
      samples = [...samples, midiToHz(note.midi)];
    }

    if (elapsedMs >= CALIBRATION_SECONDS * 1000) {
      stopCollecting();
      range = estimatePitchRange(samples);
      phase = 'result';
      render();
    }
  };

  const start = (): void => {
    samples = [];
    elapsedMs = 0;
    range = null;
    phase = 'collecting';
    startedAtMs = performance.now();
    frameHandle = requestAnimationFrame(collect);
    render();
  };

  const render = (): void => {
    const view = calibrationView({
      phase,
      samples: samples.length,
      elapsedMs,
      range,
      currentRange,
      micOn: session.state().mode === 'listening',
    });
    status.textContent = view.statusText;
    progress.value = view.progress;
    progress.hidden = view.progress <= 0;
    button.textContent = view.buttonText;
    secondary.textContent = view.secondaryText ?? '';
    secondary.hidden = view.secondaryText === null;
  };

  button.addEventListener('click', () => {
    if (phase === 'collecting') {
      stopCollecting();
      phase = 'idle';
      render();
      return;
    }
    if (phase === 'result') {
      if (range === null) {
        phase = 'idle';
        render();
        return;
      }
      // Применение меняет банк и трекер, а они создаются при старте
      // страницы: честный способ — сохранить и перезагрузить.
      savePitchRange(range);
      globalThis.location?.reload?.();
      return;
    }
    start();
  });

  secondary.addEventListener('click', () => {
    if (phase === 'result') {
      phase = 'idle';
      render();
      return;
    }
    clearPitchRange();
    currentRange = null;
    globalThis.location?.reload?.();
  });

  render();

  return {
    element: root,
    destroy: () => {
      stopCollecting();
      root.replaceChildren();
    },
  };
};
