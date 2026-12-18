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
 *   - **Гармония** — вторая, тусклая точка: та нота, которой приложение
 *     сейчас подыгрывает. Видно, что оно отвечает, а не молчит.
 *   - **Спектр** — живой звук снизу: видно, что играет терменвокс.
 *   - **Таймлайн лупа** — записанные удары, сетка и бегунок: видно, что
 *     записано и где сейчас играет.
 *
 * Рисование — canvas: 60 кадров в секунду через DOM-узлы съедали бы кадры
 * браузера, а здесь всё, что двигается, — это линии и кружки.
 *
 * Три решения по качеству картинки
 * --------------------------------
 *  - **retina**: размер буфера — в devicePixelRatio раз больше размера
 *    на экране, иначе на телефоне с 3× картинка мыльная;
 *  - **адаптивность**: ширина сцены берётся у контейнера, поэтому на
 *    телефоне поле не уезжает за край;
 *  - **без пересборки DOM**: список патча пересоздаётся только когда
 *    изменились привязки, каждый кадр обновляются только значения.
 */

import type { Registry } from '~/application/registry';
import type { Session, SessionState } from '~/application/session';
import type { ParamBank, ParamId } from '~/domain/params/types';
import { stepDurationMs } from '~/domain/grid/quantize';
import { centsFromMidi } from '~/domain/audio/noteMath';
import { phaseInCycle, stepsInLoop } from '~/domain/pattern/loop';
import { CELLO_PITCH_SPAN } from '~/presentation/theremin';
import { HAND_EDGES } from '~/presentation/cameraPanel';
import { rulerBands } from '~/presentation/pitchRuler';
import { CHORD_CENTER_X, chordDegreeFor, chordSectorCount } from '~/domain/harmony/scaleChords';
import type { ScaleSetting } from '~/domain/audio/scale';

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
 * Y ноты на поле: чем выше нота, тем выше точка.
 *
 * Диапазон берётся из шкалы оси высоты, а не из константы: шкала источника —
 * свойство источника, и жёсткий MIDI-диапазон однажды разошёёлся бы с
 * ним (так уже было с диапазоном параметра голоса).
 */
export const noteY = (
  midi: number,
  bounds: Bounds,
  scale: { readonly min: number; readonly max: number },
): number => {
  const span = Math.max(scale.max - scale.min, 1);
  const normalized = Math.min(Math.max((midi - scale.min) / span, 0), 1);
  // Ноты ниже — ниже на экране: так же, как на термене.
  return bounds.y + bounds.height - 24 - normalized * (bounds.height - 48);
};

/**
 * Положение точки по высоте: чем выше нота, тем выше точка.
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
  return { x, y: noteY(midi, bounds, scale), active: true };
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

/**
 * Спектр → линия: значения 0…255 превращаются в высоты над низом поля.
 *
 * Чистая функция — чтобы рисование проверялось тестом, а не глазами.
 */
export const spectrumCurve = (
  spectrum: readonly number[],
  bounds: Bounds,
  bars = 48,
): readonly { readonly x: number; readonly y: number }[] => {
  if (spectrum.length === 0) return [];
  const points: { x: number; readonly y: number }[] = [];
  const step = spectrum.length / bars;
  for (let bar = 0; bar < bars; bar += 1) {
    const from = Math.floor(bar * step);
    const to = Math.max(from + 1, Math.floor((bar + 1) * step));
    let peak = 0;
    for (let i = from; i < to && i < spectrum.length; i += 1) {
      peak = Math.max(peak, spectrum[i] ?? 0);
    }
    const normalized = Math.min(Math.max(peak / 255, 0), 1);
    const x = bounds.x + (bar / Math.max(bars - 1, 1)) * bounds.width;
    points.push({ x, y: bounds.y + bounds.height - normalized * (bounds.height * 0.32) });
  }
  return points;
};

/**
 * Орб руки на поле высоты.
 *
 * Обе руки видны всегда, когда камера их держит: правая — холодный свет,
 * левая — тёплый. Высота оси 0…1 ложится на поле так же, как нота:
 * поднятая рука — выше на экране.
 */
export const handOrb = (
  height: number | undefined,
  side: 'right' | 'left',
  bounds: Bounds,
): { readonly x: number; readonly y: number; readonly active: boolean } => {
  if (height === undefined || !Number.isFinite(height)) {
    // Руки нет: орб тускнеет к полу, но остаётся на месте — видно, откуда
    // она пропала, а не «что-то исчезло».
    const resting = side === 'right' ? 0.74 : 0.26;
    return { x: bounds.x + bounds.width * resting, y: bounds.y + bounds.height - 24, active: false };
  }
  const clamped = Math.min(Math.max(height, 0), 1);
  // Правая рука — орб СПРАВА: центр должен совпадать с рукой, которой
  // играешь (просьба игрока: «шар справа, как рука справа»).
  const resting = side === 'right' ? 0.74 : 0.26;
  return {
    x: bounds.x + bounds.width * resting,
    y: bounds.y + bounds.height - 24 - clamped * (bounds.height - 48),
    active: true,
  };
};

/**
 * Нота, которая звучит прямо сейчас.
 *
 * Приоритет — применённый параметр `voice.pitch`: это честный «что слышно»,
 * независимо от того, кто ведёт высоту (рука, клавиша). Нота из оси
  * высоты — запас, пока привязка не сработала.
 */
export const soundingNote = (
  state: SessionState,
): { readonly text: string; readonly cents: number } | null => {
  const appliedPitch = state.params.get('voice.pitch');
  if (appliedPitch !== undefined && Number.isFinite(appliedPitch)) {
    return { text: noteLabel(appliedPitch), cents: centsFromMidi(appliedPitch) };
  }
  if (state.note !== null) return { text: state.note.name, cents: state.note.cents };
  return null;
};

/**
 * Цвет ноты на радуге: чем выше нота, тем дальше по спектру.
 *
 * Холистическая визуализация: обе руки и голос горят ОДНИМ цветом —
 * цветом звучащей ноты. Окно — виолончельное (E3…A4): низ — красный,
 * верх — пурпурный, между ними вся радуга по порядку. null — ноты нет.
 */
export const rainbowHue = (midi: number | null | undefined): number | null => {
  if (midi === null || midi === undefined || !Number.isFinite(midi)) return null;
  const span = CELLO_PITCH_SPAN.max - CELLO_PITCH_SPAN.min;
  const position = (midi - CELLO_PITCH_SPAN.min) / span;
  return Math.min(Math.max(position, 0), 1) * 300;
};

/**
 * Статус лупа — одна строка, которая отвечает на вопрос «что происходит с
 * моим ритмом»: стучу — записываю; замолчал — луп замкнулся и повторяется.
 */
export const loopStatusText = (
  rhythm: SessionState['rhythm'],
): string => {
  const open = rhythm.pattern.cycleMs <= 0;
  if (open) {
    // Лупер выключен — честно говорим об этом: удары звучат, но в луп
    // не пишутся, пока запись не включена (кнопка «Записать луп»).
    if (!rhythm.recording) return 'ЛУП ВЫКЛЮЧЕН';
    return rhythm.pattern.hits.length > 0
      ? `СТУЧИ — ЗАПИСЫВАЮ · ${rhythm.pattern.hits.length}`
      : 'СТУЧИ — НАЧНУ С ПЕРВОГО УДАРА';
  }
  return `ЛУП ЗАМКНУТ · ${rhythm.pattern.hits.length} УДАРОВ`;
};

export type StageOptions = {
  readonly session: Session;
  readonly registry: Registry;
  readonly params: ParamBank;
  /** Текущая нота гармонии: что приложение подыгрывает. */
  readonly harmony?: { readonly state: () => { readonly activeMidi: number | null } };
  /** Живой спектр микрофона (0…255 по частотам); null — звука нет. */
  readonly getSpectrum?: () => readonly number[] | null;
  /** Текущий корень баса: в чём он сейчас играет. */
  readonly bass?: { readonly state: () => { readonly rootMidi: number | null } };
  /** Аккорды-арпеджио: тумблер и переключение рисунка на кнопках сцены. */
  readonly chords?: {
    readonly toggle: () => boolean;
    readonly state: () => boolean;
    /** Переключить рисунок арпеджио и вернуть его метку (↑ / ↓ / ↕). */
    readonly cyclePattern: () => string;
  };
  /** Живой лад: колесо аккордов и линейка рисуются по его ступеням. */
  readonly scale?: () => ScaleSetting;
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

/** Римские цифры ступеней: подписи секторов колеса аккордов. */
const ROMAN_NUMERALS = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];

/** Палитра сцены: космос — глубокий фон, свет — акценты. */
const COLOR_FIELD = 'rgba(10, 12, 22, 0.62)';
const COLOR_TIMELINE = 'rgba(8, 10, 18, 0.62)';
const COLOR_INK = '#eaf7ff';
const COLOR_MUTED = 'rgba(158, 178, 204, 0.9)';
const COLOR_REC = '#ff6b5e';
const COLOR_HARMONY = '#b48cff';
const COLOR_VOICE = '#7ef0ff';
/** Создать сцену над сессией. */
export const createStage = (options: StageOptions): Stage => {
  const { session, registry, params } = options;

  const root = document.createElement('div');
  root.className = 'stage';

  const canvas = document.createElement('canvas');
  canvas.className = 'stage__canvas';

  const controls = document.createElement('div');
  controls.className = 'stage__controls';

  const recordButton = document.createElement('button');
  recordButton.className = 'stage__button';
  recordButton.type = 'button';
  recordButton.textContent = 'Записать луп';

  // Лупер — два клика, НЕ удержание (просьба игрока: обе руки заняты
  // инструментом, держать кнопку нечем). Первый клик — «вкл»: запись с
  // чистого листа. Второй — «стоп»: короткий хвост, цикл замыкается и
  // мелодия повторяется. Обычный click покрывает и клавиатуру (Enter и
  // пробел браузер сам превращает в click на кнопке).
  const toggleRecording = (): void => {
    const rhythm = session.state().rhythm;
    // Запись идёт, только пока цикл открыт: цикл замкнулся (автоматом по
    // паузе) — запись уже закончилась, клик начнёт новую попытку.
    if (rhythm.recording && rhythm.pattern.cycleMs <= 0) {
      session.finishRecording();
      return;
    }
    session.clearLoop();
    session.setRecording(true);
  };
  recordButton.addEventListener('click', toggleRecording);

  const shorterButton = document.createElement('button');
  shorterButton.className = 'stage__button';
  shorterButton.type = 'button';
  shorterButton.textContent = 'Короче ×2';
  shorterButton.addEventListener('click', () => {
    session.setCycleLength(0.5);
  });

  const longerButton = document.createElement('button');
  longerButton.className = 'stage__button';
  longerButton.type = 'button';
  longerButton.textContent = 'Длиннее ×2';
  longerButton.addEventListener('click', () => {
    session.setCycleLength(2);
  });

  // Аккорды-арпеджио: тумблер рядом с лупом — включается одним тапом.
  const chordsButton = document.createElement('button');
  chordsButton.className = 'stage__button';
  chordsButton.type = 'button';
  chordsButton.textContent = 'Аккорды: выкл';
  chordsButton.addEventListener('click', () => {
    const on = options.chords?.toggle() ?? false;
    chordsButton.textContent = on ? 'Аккорды: вкл' : 'Аккорды: выкл';
    chordsButton.classList.toggle('stage__button--recording', on);
  });
  if (options.chords !== undefined) {
    chordsButton.textContent = options.chords.state() ? 'Аккорды: вкл' : 'Аккорды: выкл';
  }
  // Рисунок арпеджио: ↑ вверх, ↓ вниз, ↕ маятником — наглядной кнопкой.
  const patternButton = document.createElement('button');
  patternButton.className = 'stage__button';
  patternButton.type = 'button';
  patternButton.textContent = 'Арпеджио: ↑';
  patternButton.addEventListener('click', () => {
    const label = options.chords?.cyclePattern() ?? '↑';
    patternButton.textContent = `Арпеджио: ${label}`;
  });

  const clearButton = document.createElement('button');
  clearButton.className = 'stage__button';
  clearButton.type = 'button';
  clearButton.textContent = 'Очистить луп';
  clearButton.addEventListener('click', () => {
    session.clearLoop();
  });

  controls.append(recordButton, chordsButton, patternButton, shorterButton, longerButton, clearButton);

  const caption = document.createElement('div');
  caption.className = 'stage__caption';

  // Патч: канал → параметр, с живым значением параметра.
  const patch = document.createElement('div');
  patch.className = 'patch';

  // Патч — второстепенное: сворачивается, чтобы кнопки и сцена не
// уезжали за экран (просьба игрока: «кнопки улетают вниз»).
const patchBox = document.createElement('details');
patchBox.className = 'stage__patch';
const patchSummary = document.createElement('summary');
patchSummary.textContent = 'Патч: что на что';
patchBox.append(patchSummary, patch);
root.append(canvas, controls, patchBox, caption);

  const ctx = canvas.getContext('2d');
  const scale = registry.axisScale('mic.pitch');
  const pitchScale = scale !== undefined && scale.kind === 'midi'
    ? { min: scale.min, max: scale.max }
    : { min: 50, max: 100 };

  /** Последняя подпись патча: по ней пересоздаются строки. */
  let patchSignature = '';
  /** Живые значения параметров: по ним двигаются полоски патча. */
  const patchFills: HTMLElement[] = [];

  const renderPatch = (state: SessionState): void => {
    const rows = patchRows(registry, params, state.params);
    const signature = rows.map((row) => `${row.from}>${row.to}`).join('|');
    if (signature !== patchSignature) {
      patchSignature = signature;
      patchFills.length = 0;
      const nodes = rows.map((row) => {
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
        track.append(fill);
        rowEl.append(from, arrow, to, track);
        patchFills.push(fill);
        return rowEl;
      });
      patch.replaceChildren(...nodes);
    }
    // Значения меняются каждый кадр — меняем только ширину полоски.
    rows.forEach((row, index) => {
      const fill = patchFills[index];
      if (fill === undefined) return;
      if (row.value === null) {
        fill.style.width = '0%';
        return;
      }
      fill.style.width = `${Math.round(Math.min(Math.max(row.value, 0), 1) * 100)}%`;
    });
  };

  /** Размер canvas под контейнер и под плотность экрана. */
  const resize = (): { readonly width: number; readonly height: number } => {
    const dpr = Math.min(globalThis.devicePixelRatio ?? 1, 2);
    const cssWidth = Math.max(canvas.clientWidth || STAGE_WIDTH, 240);
    // Визуализация почти на весь экран: высота — от размера окна, а не
    // фиксированная пропорция (просьба игрока: «сцена на весь экран»).
    const cssHeight = Math.max(
      360,
      Math.min(
        Math.round(cssWidth * 0.85),
        Math.round((globalThis.innerHeight ?? 900) - 150),
      ),
    );
    const bufferWidth = Math.round(cssWidth * dpr);
    const bufferHeight = Math.round(cssHeight * dpr);
    if (canvas.width !== bufferWidth || canvas.height !== bufferHeight) {
      canvas.width = bufferWidth;
      canvas.height = bufferHeight;
      canvas.style.height = `${cssHeight}px`;
    }
    ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { width: cssWidth, height: cssHeight };
  };

  const render = (state: SessionState): void => {
    if (ctx === null) return;
    const { width, height } = resize();
    const { field, timeline } = stageLayout(width, height);

    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = COLOR_FIELD;
    ctx.fillRect(field.x, field.y, field.width, field.height);
    ctx.fillStyle = COLOR_TIMELINE;
    ctx.fillRect(timeline.x, timeline.y, timeline.width, timeline.height);

    // ── Руки по фону: скелет просвечивает за визуализацией ─────────
    // Позиция ладоней зеркалится (фронтальная камера), линии — тенью,
    // чтобы поле оставалось главным. Отдельного блока «руки» больше нет:
    // фон показывает, где руки и что видит камера.
    for (const [channel, color] of [
      ['hand.points', 'rgba(126, 240, 255, 0.15)'],
      ['left.points', 'rgba(255, 196, 107, 0.13)'],
    ] as const) {
      const pts = state.points.get(channel);
      if (pts === undefined || pts.length < 21) continue;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (const [a, b] of HAND_EDGES) {
        const pa = pts[a];
        const pb = pts[b];
        if (pa === undefined || pb === undefined) continue;
        ctx.moveTo((1 - pa.x) * width, pa.y * height);
        ctx.lineTo((1 - pb.x) * width, pb.y * height);
      }
      ctx.stroke();
    }

    // ── Колесо аккордов: в каком секторе правая рука ────────────────
    if (options.chords?.state() === true && options.scale !== undefined) {
      const setting = options.scale();
      const sectors = chordSectorCount(setting);
      if (sectors > 0) {
        // Колесо — СЛЕВА, внутри поля: центр поля, граница — борт поля.
        const cx = field.x + field.width / 2;
        const cy = field.y + field.height / 2;
        const radius = Math.min(field.width, field.height) / 2 - 10;
        // Границы секторов: тоника вверху, по часовой — как в домене.
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.10)';
        ctx.lineWidth = 1;
        for (let i = 0; i < sectors; i += 1) {
          const angle = -Math.PI / 2 + (i / sectors) * Math.PI * 2;
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius);
          ctx.stroke();
        }
        // Активный сектор подсвечен, подпись ступени — на колесе.
        const leftX = state.channels.get('left.x') ?? 0.5;
        const leftY = state.channels.get('left.height') ?? 0.5;
        const degree = chordDegreeFor(leftX, leftY, setting);
        const from = -Math.PI / 2 + (degree / sectors) * Math.PI * 2;
        const to = from + (Math.PI * 2) / sectors;
        ctx.fillStyle = 'rgba(126, 240, 255, 0.09)';
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.arc(cx, cy, radius, from, to);
        ctx.closePath();
        ctx.fill();
        ctx.font = '600 12px system-ui, sans-serif';
        for (let i = 0; i < sectors; i += 1) {
          const mid = -Math.PI / 2 + ((i + 0.5) / sectors) * Math.PI * 2;
          const active = i === degree;
          ctx.fillStyle = active ? COLOR_VOICE : 'rgba(158, 178, 204, 0.45)';
          const label = ROMAN_NUMERALS[i] ?? String(i + 1);
          ctx.fillText(label, cx + Math.cos(mid) * radius * 0.72 - 8, cy + Math.sin(mid) * radius * 0.72 + 4);
        }
        // Летящая точка: где ЛЕВАЯ рука внутри колеса — видно, до какой
        // границы сектора осталось дойти. Сырой центр колеса 0.7, плечо
        // 0.35 кадра до обода.
        const dotScale = radius / 0.35;
        // Зеркально: точка движется в ту же сторону, что и рука на экране.
        const dotX = cx - (leftX - CHORD_CENTER_X) * dotScale;
        const dotY = cy - (leftY - 0.5) * dotScale;
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(dotX, dotY);
        ctx.stroke();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(dotX, dotY, 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = COLOR_MUTED;
        ctx.font = '11px system-ui, sans-serif';
      }
    }

    // ── Поле высоты ──────────────────────────────────────────────────
    ctx.strokeStyle = 'rgba(126, 240, 255, 0.10)';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i += 1) {
      const y = field.y + 24 + (i / 4) * (field.height - 48);
      ctx.beginPath();
      ctx.moveTo(field.x + 16, y);
      ctx.lineTo(field.x + field.width - 16, y);
      ctx.stroke();
    }
    ctx.fillStyle = COLOR_MUTED;
    ctx.font = '11px system-ui, sans-serif';
    ctx.fillText('высота', field.x + 16, field.y + 18);
    ctx.fillText('громкость', field.x + 16, field.y + field.height - 8);

    // ── Спектр: живой звук ──────────────────────────────────────────
    const spectrum = options.getSpectrum?.() ?? null;
    if (spectrum !== null && spectrum.length > 0) {
      const points = spectrumCurve(spectrum, field);
      if (points.length > 1) {
        // Аврора: спектр — живой свет, а не линия на приборе.
        const aurora = ctx.createLinearGradient(field.x, 0, field.x + field.width, 0);
        aurora.addColorStop(0, 'rgba(126, 240, 255, 0.6)');
        aurora.addColorStop(0.6, 'rgba(180, 140, 255, 0.55)');
        aurora.addColorStop(1, 'rgba(255, 196, 107, 0.5)');
        ctx.strokeStyle = aurora;
        ctx.lineWidth = 1.8;
        ctx.shadowColor = 'rgba(126, 240, 255, 0.5)';
        ctx.shadowBlur = 8;
        ctx.beginPath();
        ctx.moveTo(points[0]?.x ?? 0, points[0]?.y ?? 0);
        for (const point of points) ctx.lineTo(point.x, point.y);
        ctx.stroke();
        ctx.shadowBlur = 0;
      }
    }

    const level = state.channels.get('left.depth') ?? 0;
    const marker = fieldMarker(state.note?.midi ?? null, level, field, pitchScale);

    // ── Два центра: руки и звук — одно цветное целое ────────────────
    // Обе руки горят цветом звучащей ноты (радуга идёт за высотой):
    // человек видит ЖЕСТ и ЗВУК как одну картинку. Правый центр растёт
    // от силы игры (сжатие + движение), левый дышит от вибрато.
    // Свечение — радиальные градиенты: shadowBlur на каждый кадр слишком
    // дорог для слабых устройств (просьба игрока: визуализация лёгкая).
    const hue = rainbowHue(state.params.get('voice.pitch') ?? state.note?.midi ?? null);
    const force = Math.min(Math.max(state.params.get('voice.level') ?? 0, 0), 1);
    const bow = Math.min(Math.max(state.channels.get('right.bowSpeed') ?? 0, 0), 1);
    const tremble = Math.min(Math.max(state.channels.get('left.vibratoDepth') ?? 0, 0), 1);
    const bend = Math.min(Math.max(state.channels.get('left.bend') ?? 0, 0), 1);
    // Пульс вибрато: кольцо дышит НА ЧАСТОТЕ вибрато — видно, что считано.
    const vibRate = Math.max(state.channels.get('left.vibratoRate') ?? 5.5, 0.5);
    const nowSec = performance.now() / 1000;
    const pulse = tremble > 0.02 ? Math.sin(nowSec * vibRate * Math.PI * 2) : 0;
    const drawCenter = (
      x: number, y: number, radius: number, active: boolean, orbHue: number | null,
    ): void => {
      const color = orbHue === null ? 'rgba(154, 178, 204, 0.5)' : `hsla(${orbHue}, 88%, 66%, 1)`;
      const glowColor = orbHue === null
        ? 'rgba(154, 178, 204, 0.18)'
        : `hsla(${orbHue}, 88%, 66%, ${0.12 + force * 0.4})`;
      const glow = ctx.createRadialGradient(x, y, 1, x, y, radius * 3.2);
      glow.addColorStop(0, glowColor);
      glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(x, y, radius * 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = active ? 0.95 : 0.3;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x, y, active ? radius : 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
    };
    const centerHue = hue ?? 190;
    // ── Линейка высоты справа: где рука и когда переключится нота ──
    const stripW = 44;
    const stripX = width - stripW - 10;
    const stripTop = 14;
    const stripBottom = height - 14;
    const yOfHeight = (h: number): number =>
      stripBottom - Math.min(Math.max(h, 0), 1) * (stripBottom - stripTop);
    const bands = options.scale !== undefined
      ? rulerBands(options.scale(), CELLO_PITCH_SPAN)
      : [];
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = 1;
    ctx.strokeRect(stripX, stripTop, stripW, stripBottom - stripTop);
    ctx.font = '9px system-ui, sans-serif';
    for (const band of bands) {
      const bandTop = yOfHeight(band.from);
      const bandBottom = yOfHeight(band.to);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.05)';
      ctx.fillRect(stripX, bandTop, stripW, Math.max(bandBottom - bandTop, 1));
      ctx.fillStyle = 'rgba(158, 178, 204, 0.75)';
      const nameY = Math.min(Math.max(bandTop + 11, stripTop + 10), stripBottom - 4);
      ctx.fillText(band.name, stripX + stripW - 4 - ctx.measureText(band.name).width, nameY);
    }
    // Маркер: где ПРАВАЯ рука сейчас — до границы следующей ноты видно.
    const rightHandHeight = state.channels.get('right.height');
    const rightHandActive = rightHandHeight !== undefined && Number.isFinite(rightHandHeight);
    if (rightHandActive) {
      const markerY = yOfHeight(rightHandHeight);
      ctx.strokeStyle = 'rgba(126, 240, 255, 0.85)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(stripX, markerY);
      ctx.lineTo(stripX + stripW, markerY);
      ctx.stroke();
    }
    const stripCx = stripX + stripW / 2;
    const rightY = rightHandActive ? yOfHeight(rightHandHeight) : stripBottom;
    // ЛЕВЫЙ центр — в поле у колеса; ПРАВЫЙ центр — на линейке:
    // движение правой руки видно там же, где её ноты.
    const leftOrb = handOrb(state.channels.get('left.height'), 'left', field);
    drawCenter(stripCx, rightY, 7 + force * 11, rightHandActive, rightHandActive ? centerHue : null);
    drawCenter(leftOrb.x, leftOrb.y, 7 + tremble * 9 + pulse * tremble * 5, leftOrb.active, leftOrb.active ? centerHue : null);
    if (bend > 0.02 && hue !== null) {
      // Рычаг бенда: чем сильнее качнулся прижатый палец, тем длиннее
      // луч от левого центра — бенд виден глазами, а не только на слух.
      const leftOrb = handOrb(state.channels.get('left.height'), 'left', field);
      const lever = bend * 44;
      ctx.strokeStyle = `hsla(${centerHue}, 88%, 66%, 0.85)`;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(leftOrb.x + 11, leftOrb.y);
      ctx.lineTo(leftOrb.x + 11 + lever, leftOrb.y);
      ctx.stroke();
      ctx.fillStyle = `hsla(${centerHue}, 88%, 66%, 0.9)`;
      ctx.beginPath();
      ctx.arc(leftOrb.x + 11 + lever, leftOrb.y, 3.5, 0, Math.PI * 2);
      ctx.fill();
    }
    if (bow > 0.02 && hue !== null) {
      // Кольцо движения: правая рука ведёт — кольцо расходится вокруг
      // центра на линейке.
      ctx.strokeStyle = `hsla(${hue}, 88%, 66%, 0.45)`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(stripCx, rightY, 7 + force * 11 + 4 + bow * 12, 0, Math.PI * 2);
      ctx.stroke();
    }

    // ── Гармония: чем приложение подыгрывает ────────────────────────
    const harmonyMidi = options.harmony?.state().activeMidi ?? null;
    if (harmonyMidi !== null && marker.active) {
      const harmonyY = noteY(harmonyMidi, field, pitchScale);
      // Нить между голосом и ответом: видно, что это один разговор.
      ctx.strokeStyle = 'rgba(154, 149, 142, 0.35)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(marker.x, marker.y);
      ctx.lineTo(marker.x, harmonyY);
      ctx.stroke();
      ctx.fillStyle = COLOR_HARMONY;
      ctx.shadowColor = COLOR_HARMONY;
      ctx.shadowBlur = 12;
      ctx.beginPath();
      ctx.arc(marker.x, harmonyY, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;
    }

    if (marker.active) {
      // Голос — светящаяся орба с гало: «звук» на экране, а не точка.
      const halo = ctx.createRadialGradient(marker.x, marker.y, 2, marker.x, marker.y, 22);
      halo.addColorStop(0, 'rgba(126, 240, 255, 0.85)');
      halo.addColorStop(1, 'rgba(126, 240, 255, 0)');
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(marker.x, marker.y, 22, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = COLOR_VOICE;
      ctx.beginPath();
      ctx.arc(marker.x, marker.y, 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;
    } else {
      ctx.strokeStyle = 'rgba(154, 149, 142, 0.6)';
      ctx.beginPath();
      ctx.arc(marker.x, marker.y, 9, 0, Math.PI * 2);
      ctx.stroke();
    }

    // ── Таймлайн лупа ────────────────────────────────────────────────
    // Свободный темп: таймлайн — время цикла, пропорциональное, без сетки.
    const { pattern, recording, playheadMs } = state.rhythm;
    const closed = pattern.cycleMs > 0;
    const periodMs = closed
      ? pattern.cycleMs
      : stepsInLoop(pattern) * stepDurationMs(pattern.grid);

    // Статус — главный ответ на «что с моим ритмом»: строка светится и
    // меняется в момент замыкания цикла, а не прячется в панели ниже.
    ctx.fillStyle = closed ? COLOR_VOICE : COLOR_REC;
    ctx.font = '600 12px system-ui, sans-serif';
    ctx.fillText(loopStatusText(state.rhythm), timeline.x + 12, timeline.y + 20);
    ctx.fillStyle = COLOR_MUTED;
    ctx.font = '11px system-ui, sans-serif';
    ctx.fillText(`${Math.round(state.rhythm.tempoBpm)} BPM`, timeline.x + 12, timeline.y + timeline.height - 10);
    if (recording) {
      const pulse = 0.6 + 0.4 * Math.sin(performance.now() / 180);
      ctx.globalAlpha = pulse;
      ctx.fillStyle = COLOR_REC;
      ctx.shadowColor = COLOR_REC;
      ctx.shadowBlur = 10;
      ctx.beginPath();
      ctx.arc(timeline.x + timeline.width - 22, timeline.y + 14, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.globalAlpha = 1;
    }

    // Доли: у закрытого цикла — четверти ЦИКЛА (свободный темп); у открытой
    // записи — сетка, потому что фазы ещё нет.
    const beatCount = closed ? 4 : Math.max(1, Math.round(stepsInLoop(pattern) / 4));
    for (let beat = 0; beat < beatCount; beat += 1) {
      const x = timeline.x + (beat / beatCount) * timeline.width;
      ctx.strokeStyle = 'rgba(232, 230, 227, 0.22)';
      ctx.beginPath();
      ctx.moveTo(x, timeline.y + 26);
      ctx.lineTo(x, timeline.y + timeline.height - 22);
      ctx.stroke();
    }

    // Записанные удары: положение — ФАЗА в цикле, а не шаг сетки. Чем
    // сильнее, тем крупнее точка.
    const hitX = (hit: { readonly atMs: number }): number => {
      if (!closed) {
        const total = stepsInLoop(pattern);
        return stepX(stepsInLoop(pattern) > 0 ? Math.floor(phaseInCycle(pattern, hit.atMs) / 4) : 0, total, timeline);
      }
      const phase = ((hit.atMs - pattern.cycleStartMs) % pattern.cycleMs + pattern.cycleMs) % pattern.cycleMs;
      return timeline.x + (phase / pattern.cycleMs) * timeline.width;
    };
    for (const hit of pattern.hits) {
      const y = timeline.y + timeline.height / 2;
      ctx.fillStyle = COLOR_INK;
      ctx.shadowColor = COLOR_VOICE;
      ctx.shadowBlur = 9;
      ctx.beginPath();
      ctx.arc(hitX(hit), y, 4 + hit.strength * 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;
    }

    // Бегунок: где цикл прямо сейчас (фаза playhead в цикле).
    const headPhase = closed
      ? ((playheadMs - pattern.cycleStartMs) % pattern.cycleMs + pattern.cycleMs) % pattern.cycleMs
      : playheadMs;
    const headX = playheadX(headPhase, periodMs, timeline);
    ctx.strokeStyle = COLOR_REC;
    ctx.lineWidth = 2;
    ctx.shadowColor = COLOR_REC;
    ctx.shadowBlur = 8;
    ctx.beginPath();
    ctx.moveTo(headX, timeline.y + 24);
    ctx.lineTo(headX, timeline.y + timeline.height - 20);
    ctx.stroke();
    ctx.shadowBlur = 0;

    // ── Большая нота: что звучит прямо сейчас ──────────────────────
    const sounding = soundingNote(state);
    if (sounding !== null) {
      const centerX = field.x + field.width / 2;
      const centerY = field.y + field.height * 0.42;
      ctx.textAlign = 'center';
      ctx.fillStyle = COLOR_INK;
      ctx.shadowColor = COLOR_VOICE;
      ctx.shadowBlur = 24;
      ctx.font = `700 ${Math.round(field.width * 0.17)}px system-ui, sans-serif`;
      ctx.fillText(sounding.text, centerX, centerY);
      ctx.shadowBlur = 0;
      ctx.font = '600 13px system-ui, sans-serif';
      ctx.fillStyle = COLOR_MUTED;
      const sign = sounding.cents >= 0 ? '+' : '−';
      ctx.fillText(`${sign}${Math.abs(Math.round(sounding.cents))}¢`, centerX, centerY + 22);
      ctx.textAlign = 'left';
    } else {
      ctx.textAlign = 'center';
      ctx.fillStyle = COLOR_MUTED;
      ctx.font = '600 15px system-ui, sans-serif';
      ctx.fillText('подай сигнал', field.x + field.width / 2, field.y + field.height * 0.42);
      ctx.textAlign = 'left';
    }

    // ── Патч и подписи ──────────────────────────────────────────────
    renderPatch(state);

    const noteText = state.note === null ? '—' : `${state.note.name} ${state.note.cents >= 0 ? '+' : ''}${Math.round(state.note.cents)}¢`;
    const harmonyText = harmonyMidi === null ? '' : ` · подыгрывает: ${noteLabel(harmonyMidi)}`;
    const bassRoot = options.bass?.state().rootMidi ?? null;
    const bassText = bassRoot === null ? '' : ` · бас: ${noteLabel(bassRoot)}`;
    // Тип последнего удара — в подписи: видно, ЧТО приложение услышало
    // (click, kick, …), а не только сколько ударов в лупе.
    const hitText = state.rhythm.lastHit === null
      ? ''
      : ` · удар: ${state.rhythm.lastHit.kind ?? '?'}`;
    caption.textContent = `${noteText}${harmonyText}${bassText}${hitText} · ${state.rhythm.tempoBpm} BPM · ${recording ? 'запись' : 'без записи'} · ударов: ${pattern.hits.length}`;
    const takeInProgress = recording && pattern.cycleMs <= 0;
    recordButton.textContent = takeInProgress
      ? 'Стоп — зациклить'
      : 'Записать луп';
    recordButton.classList.toggle('stage__button--recording', takeInProgress);
    // Длина цикла меняется, только когда цикл закрыт: у открытой записи
    // длины ещё нет.
    shorterButton.disabled = pattern.cycleMs <= 0;
    longerButton.disabled = pattern.cycleMs <= 0;
  };

  const unsubscribe = session.subscribe(render);
  render(session.state());

  // Своя анимация: бегунок и спектр живут сами, даже когда событий нет.
  let frame: number | null = null;
  const animate = (): void => {
    frame = requestAnimationFrame(animate);
    render(session.state());
  };
  if (typeof requestAnimationFrame === 'function') {
    frame = requestAnimationFrame(animate);
  }

  return {
    element: root,
    destroy: () => {
      unsubscribe();
      if (frame !== null) cancelAnimationFrame(frame);
      root.replaceChildren();
    },
  };
};

/** Имя ноты для подписи: гармония и бас тоже ноты, а не числа. */
export const noteLabel = (midi: number): string => {
  const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const octave = Math.floor(midi / 12) - 1;
  const name = names[((midi % 12) + 12) % 12];
  return `${name}${octave}`;
};
