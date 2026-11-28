/**
 * Сцена: приборная панель инструмента.
 *
 * Приложение по сути — «источник → привязка → живой параметр → звук», и
 * старая раскладка (список виджетов сверху вниз) этого не показывала.
 * Сцена показывает суть на экране:
 *
 *   - **Поле высоты** — термен: по вертикали высота, по горизонтали
 *     громкость; точка — живой голос. Читается без слов: поднял руку —
 *     звук выше.
 *   - **Таймлайн лупа** — записанные удары, сетка и бегунок: видно, что
 *     записано и где сейчас играет.
 *
 * Рисование — canvas: 60 кадров в секунду через DOM-узлы съедали бы кадры
 * браузера, а здесь всё, что двигается, — это линии и кружки.
 */

import type { Registry } from '~/application/registry';
import type { Session, SessionState } from '~/application/session';
import type { ParamBank, ParamId } from '~/domain/params/types';
import { stepDurationMs } from '~/domain/grid/quantize';
import { stepsInLoop } from '~/domain/pattern/loop';

/** Логический размер сцены, px. */
export const STAGE_WIDTH = 720;
export const STAGE_HEIGHT = 320;

/** Прямоугольник области. */
export type Bounds = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};

/** Где на сцене что лежит. */
export const stageLayout = (width = STAGE_WIDTH, height = STAGE_HEIGHT): {
  readonly field: Bounds;
  readonly timeline: Bounds;
} => {
  const fieldWidth = Math.round(width * 0.38);
  const gap = 16;
  return {
    field: { x: 0, y: 0, width: fieldWidth, height },
    timeline: { x: fieldWidth + gap, y: 0, width: width - fieldWidth - gap, height },
  };
};

/**
 * Положение точки по высоте: чем выше нота, тем выше точка.
 *
 * Диапазон берётся из шкалы микрофона, а не из константы: шкала детекции —
 * свойство источника, и жёсткий MIDI-диапазон однажды разошёёлся бы с
 * ним (так уже было с диапазоном параметра голоса).
 */
export const fieldMarker = (
  midi: number | null,
  level: number,
  bounds: Bounds,
  scale: { readonly min: number; readonly max: number },
): { readonly x: number; readonly y: number; readonly active: boolean } => {
  const clampedLevel = Math.min(Math.max(level, 0), 1);
  const x = bounds.x + 16 + clampedLevel * (bounds.width - 32);
  if (midi === null || !Number.isFinite(midi)) {
    return { x, y: bounds.y + bounds.height / 2, active: false };
  }
  const span = Math.max(scale.max - scale.min, 1);
  const normalized = Math.min(Math.max((midi - scale.min) / span, 0), 1);
  // Ноты ниже — ниже на экране: так же, как на термене.
  const y = bounds.y + bounds.height - 24 - normalized * (bounds.height - 48);
  return { x, y, active: true };
};

/** X шага таймлайна. */
export const stepX = (step: number, totalSteps: number, bounds: Bounds): number => {
  if (totalSteps <= 0) return bounds.x;
  return bounds.x + (step / totalSteps) * bounds.width;
};

/** X бегунка по времени цикла. */
export const playheadX = (playheadMs: number, periodMs: number, bounds: Bounds): number => {
  if (periodMs <= 0) return bounds.x;
  const normalized = Math.min(Math.max(playheadMs / periodMs, 0), 1);
  return bounds.x + normalized * bounds.width;
};

export type StageOptions = {
  readonly session: Session;
  readonly registry: Registry;
  readonly params: ParamBank;
};

/**
 * Строка «патча»: канал источника → параметр звука и его живое значение.
 *
 * Это и есть суть приложения («любой вход — инструмент»), и раньше её не
 * было видно нигде: привязки жили в редакторе, а их действие — в звуке.
 */
export type PatchRow = {
  readonly from: string;
  readonly to: string;
  /** Живое значение параметра, 0…1 в своей шкале; null — параметра ещё нет. */
  readonly value: number | null;
  /** Триггерная привязка (удар → действие): показывается отдельно. */
  readonly isAction: boolean;
};

/** Собрать строки патча из реестра и текущих значений параметров. */
export const patchRows = (
  registry: Registry,
  params: ParamBank,
  values: ReadonlyMap<ParamId, number>,
): readonly PatchRow[] => {
  const labelOf = (id: string): string => params.get(id)?.label ?? id;
  const rows: PatchRow[] = registry.bindings
    .filter((binding) => binding.enabled)
    .map((binding) => ({
      from: binding.channel,
      to: labelOf(binding.target),
      value: values.get(binding.target) ?? null,
      isAction: false,
    }));
  for (const binding of registry.actionBindings) {
    if (!binding.enabled) continue;
    rows.push({
      from: binding.channel,
      to: binding.action === 'percussion.hit' ? 'перкуссия' : binding.action,
      value: null,
      isAction: true,
    });
  }
  return rows;
};

export type Stage = {
  readonly element: HTMLElement;
  readonly destroy: () => void;
};

/** Создать сцену над сессией. */
export const createStage = (options: StageOptions): Stage => {
  const { session, registry, params } = options;

  const root = document.createElement('div');
  root.className = 'stage';

  const canvas = document.createElement('canvas');
  canvas.className = 'stage__canvas';
  canvas.width = STAGE_WIDTH;
  canvas.height = STAGE_HEIGHT;

  const controls = document.createElement('div');
  controls.className = 'stage__controls';

  const recordButton = document.createElement('button');
  recordButton.className = 'stage__button';
  recordButton.type = 'button';

  const clearButton = document.createElement('button');
  clearButton.className = 'stage__button';
  clearButton.type = 'button';
  clearButton.textContent = 'Очистить луп';
  clearButton.addEventListener('click', () => {
    session.clearLoop();
  });

  controls.append(recordButton, clearButton);

  const caption = document.createElement('div');
  caption.className = 'stage__caption';

  // Патч: канал → параметр, с живым значением параметра.
  const patch = document.createElement('div');
  patch.className = 'patch';

  root.append(canvas, controls, caption, patch);

  const ctx = canvas.getContext('2d');
  const scale = registry.axisScale('mic.pitch');
  const pitchScale = scale !== undefined && scale.kind === 'midi'
    ? { min: scale.min, max: scale.max }
    : { min: 50, max: 100 };

  const render = (state: SessionState): void => {
    if (ctx === null) return;
    const { field, timeline } = stageLayout(canvas.width, canvas.height);

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#1a1814';
    ctx.fillRect(field.x, field.y, field.width, field.height);
    ctx.fillStyle = '#161512';
    ctx.fillRect(timeline.x, timeline.y, timeline.width, timeline.height);

    // ── Поле высоты ──────────────────────────────────────────────────
    ctx.strokeStyle = 'rgba(232, 230, 227, 0.10)';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i += 1) {
      const y = field.y + 24 + (i / 4) * (field.height - 48);
      ctx.beginPath();
      ctx.moveTo(field.x + 16, y);
      ctx.lineTo(field.x + field.width - 16, y);
      ctx.stroke();
    }
    ctx.fillStyle = 'rgba(154, 149, 142, 0.9)';
    ctx.font = '11px system-ui, sans-serif';
    ctx.fillText('высота', field.x + 16, field.y + 18);
    ctx.fillText('громкость', field.x + 16, field.y + field.height - 8);

    const level = state.channels.get('mic.level') ?? 0;
    const marker = fieldMarker(state.note?.midi ?? null, level, field, pitchScale);
    if (marker.active) {
      ctx.fillStyle = '#e8e6e3';
      ctx.beginPath();
      ctx.arc(marker.x, marker.y, 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(232, 230, 227, 0.35)';
      ctx.beginPath();
      ctx.arc(marker.x, marker.y, 16, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.strokeStyle = 'rgba(154, 149, 142, 0.6)';
      ctx.beginPath();
      ctx.arc(marker.x, marker.y, 9, 0, Math.PI * 2);
      ctx.stroke();
    }

    // ── Таймлайн лупа ────────────────────────────────────────────────
    const { pattern, recording, playheadMs } = state.rhythm;
    const totalSteps = stepsInLoop(pattern);
    const stepMs = stepDurationMs(pattern.grid);
    const periodMs = totalSteps * stepMs;

    ctx.fillStyle = 'rgba(154, 149, 142, 0.9)';
    ctx.fillText('луп', timeline.x + 12, timeline.y + 18);
    if (recording) {
      ctx.fillStyle = '#d4574a';
      ctx.beginPath();
      ctx.arc(timeline.x + timeline.width - 22, timeline.y + 14, 5, 0, Math.PI * 2);
      ctx.fill();
    }

    // Сетка: каждая доля — светлее, каждый шаг — тусклее.
    for (let step = 0; step < totalSteps; step += 1) {
      const x = stepX(step, totalSteps, timeline);
      const isBeat = step % 4 === 0;
      ctx.strokeStyle = isBeat ? 'rgba(232, 230, 227, 0.22)' : 'rgba(232, 230, 227, 0.08)';
      ctx.beginPath();
      ctx.moveTo(x, timeline.y + 26);
      ctx.lineTo(x, timeline.y + timeline.height - 22);
      ctx.stroke();
    }

    // Записанные удары: чем сильнее, тем крупнее точка.
    for (const hit of pattern.hits) {
      const x = stepX(hit.step, totalSteps, timeline);
      const y = timeline.y + timeline.height / 2;
      ctx.fillStyle = '#e8e6e3';
      ctx.beginPath();
      ctx.arc(x, y, 4 + hit.strength * 6, 0, Math.PI * 2);
      ctx.fill();
    }

    // Бегунок: где цикл прямо сейчас.
    const headX = playheadX(playheadMs, periodMs, timeline);
    ctx.strokeStyle = '#d4574a';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(headX, timeline.y + 24);
    ctx.lineTo(headX, timeline.y + timeline.height - 20);
    ctx.stroke();

    // ── Патч: источник → параметр ───────────────────────────────────
    const rows = patchRows(registry, params, state.params);
    const rowNodes = rows.map((row) => {
      const rowEl = document.createElement('div');
      rowEl.className = row.isAction ? 'patch__row patch__row--action' : 'patch__row';
      const from = document.createElement('span');
      from.className = 'patch__from';
      from.textContent = row.from;
      const arrow = document.createElement('span');
      arrow.className = 'patch__arrow';
      arrow.textContent = '→';
      const to = document.createElement('span');
      to.className = 'patch__to';
      to.textContent = row.to;
      const track = document.createElement('span');
      track.className = 'patch__track';
      const fill = document.createElement('span');
      fill.className = 'patch__fill';
      if (row.value !== null) {
        fill.style.width = `${Math.round(Math.min(Math.max(row.value, 0), 1) * 100)}%`;
      }
      track.append(fill);
      rowEl.append(from, arrow, to, track);
      return rowEl;
    });
    patch.replaceChildren(...rowNodes);

    // ── Подписи и кнопки ────────────────────────────────────────────
    const noteText = state.note === null ? '—' : `${state.note.name} ${state.note.cents >= 0 ? '+' : ''}${Math.round(state.note.cents)}¢`;
    caption.textContent = `${noteText} · ${state.rhythm.tempoBpm} BPM · ${recording ? 'запись' : 'без записи'} · ударов: ${pattern.hits.length}`;
    recordButton.textContent = recording ? 'Остановить запись' : 'Записать';
    recordButton.classList.toggle('stage__button--recording', recording);
  };

  recordButton.addEventListener('click', () => {
    const recording = session.state().rhythm.recording;
    session.setRecording(!recording);
  });

  const unsubscribe = session.subscribe(render);
  render(session.state());

  return {
    element: root,
    destroy: () => {
      unsubscribe();
      root.replaceChildren();
    },
  };
};
