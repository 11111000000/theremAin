/**
 * Панель камеры: видео, скелет руки и метрики ладони.
 *
 * Без неё камера работает вслепую: человек не видит, что именно
 * отслеживает трекер, и не может понять, почему высота не меняется.
 *
 * Рисование — на canvas поверх видео: скелет MediaPipe — это 21 точка, а
 * DOM-элемент на каждую точку пересоздавал бы DOM на каждом кадре (30 fps).
 *
 * Зеркалирование: видео с фронтальной камеры показывается «как в зеркале»
 * (x → 1 − x), иначе движение влево на экране означало бы движение рукой
 * вправо — путать нельзя.
 */

import type { Session, SessionState } from '~/application/session';
import type { Point3 } from '~/domain/bus/types';
import { CAMERA_PREVIEW_ID } from '~/infrastructure/vision/preview';

/**
 * Скелет кисти MediaPipe: пары индексов, которые соединяются линиями.
 *
 * Порядок как в MediaPipe Hands: большой, указательный, средний, безымянный,
 * мизинец; ладонь — от запястья к основаниям пальцев.
 */
export const HAND_EDGES: readonly (readonly [number, number])[] = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

/** Метрики ладони из осей камеры (одна рука: правая или левая). */
export type HandMetrics = {
  readonly height: number;
  readonly depth: number;
  readonly openness: number;
  readonly bowSpeed: number;
  readonly vibratoDepth: number;
  readonly vibratoRate: number;
  /** Рука в кадре (близость приходит с уверенностью). */
  readonly present: boolean;
};

/** Прочитать метрики одной руки из осей сессии. */
export const handMetrics = (channels: ReadonlyMap<string, number>, prefix: 'right' | 'left' = 'right'): HandMetrics => ({
  height: channels.get(`${prefix}.height`) ?? 0,
  depth: channels.get(`${prefix}.depth`) ?? 0,
  openness: channels.get(`${prefix}.openness`) ?? 0,
  bowSpeed: channels.get(`${prefix}.bowSpeed`) ?? 0,
  vibratoDepth: channels.get(`${prefix}.vibratoDepth`) ?? 0,
  vibratoRate: channels.get(`${prefix}.vibratoRate`) ?? 0,
  present: channels.get(`${prefix}.depth`) !== undefined,
});

/**
 * Замерная строка T0: числа осей с двумя знаками.
 *
 * Полосы дают форму, числа — величину: «джиттер 0.03 или 0.30» по полосе
 * не видно, а для выбора канала громкости (depth vs openness) нужна
 * именно величина.
 */
export const handMetricsText = (channels: ReadonlyMap<string, number>): string => {
  const right = handMetrics(channels, 'right');
  const left = handMetrics(channels, 'left');
  const two = (value: number): string => value.toFixed(2);
  const hand = (metrics: HandMetrics): string =>
    `h ${two(metrics.height)} · bow ${two(metrics.bowSpeed)} · vib ${two(metrics.vibratoDepth)}@${two(metrics.vibratoRate)}`;
  return `П ${hand(right)}\nЛ ${hand(left)}`;
};

/** Частота кадров с рукой: оценка по моментам публикации состояния. */
export const estimateFps = (timestampsMs: readonly number[]): number | null => {
  if (timestampsMs.length < 2) return null;
  const first = timestampsMs[0] ?? 0;
  const last = timestampsMs[timestampsMs.length - 1] ?? 0;
  const spanMs = last - first;
  if (spanMs <= 0) return null;
  return ((timestampsMs.length - 1) / spanMs) * 1000;
};

/** Зеркальная координата X: фронтальная камера показывается как зеркало. */
export const mirroredX = (x: number): number => 1 - x;

import type { ScaleSetting } from '~/domain/audio/scale';
import { bandAtHeight, rulerBands, travelToBoundaryPercent } from '~/presentation/pitchRuler';
import { CELLO_PITCH_SPAN } from '~/presentation/theremin';

export type CameraPanelOptions = {
  readonly session: Session;
  /** Живой лад: полосы линейки перестраиваются сразу при смене. */
  readonly scale: () => ScaleSetting;
};

export type CameraPanel = {
  readonly element: HTMLElement;
  readonly destroy: () => void;
};

/** Ширина панели, px: скелет рук плюс линейка высоты справа. */
const VIDEO_WIDTH = 240;
const VIDEO_HEIGHT = 180;

/** Ширина вертикальной линейки высоты, px. */
const RULER_WIDTH = 26;

/** Сколько кадров помнит FPS-оценка: ~2 секунды при 30 fps. */
const FRAME_WINDOW = 60;

/** Моменты кадров с рукой для оценки FPS (T0). */
const frameTimes: number[] = [];

/** Создать панель камеры над сессией. */
export const createCameraPanel = (options: CameraPanelOptions): CameraPanel => {
  const { session, scale } = options;

  const root = document.createElement('div');
  root.className = 'camera';

  const title = document.createElement('div');
  title.className = 'camera__title';
  title.textContent = 'Руки · 3D';

  // Контейнер для видео: его наполняет адаптер камеры.
  const videoBox = document.createElement('div');
  videoBox.className = 'camera__video';
  videoBox.id = CAMERA_PREVIEW_ID;

  const overlay = document.createElement('canvas');
  overlay.className = 'camera__overlay';
  overlay.width = VIDEO_WIDTH;
  overlay.height = VIDEO_HEIGHT;

  const metrics = document.createElement('div');
  metrics.className = 'camera__metrics';

  const readout = document.createElement('div');
  readout.className = 'camera__readout';

  const bars = new Map<string, { fill: HTMLDivElement; label: HTMLElement }>();
  for (const [key, text] of [
    ['right.height', 'высота пр'],
    ['right.bowSpeed', 'смычок пр'],
    ['right.vibratoDepth', 'вибрато пр'],
    ['left.height', 'высота л'],
    ['left.bowSpeed', 'смычок л'],
    ['left.vibratoDepth', 'вибрато л'],
  ] as const) {
    const row = document.createElement('div');
    row.className = 'camera__metric';
    const label = document.createElement('span');
    label.className = 'camera__metricLabel';
    label.textContent = text;
    const track = document.createElement('div');
    track.className = 'camera__metricTrack';
    const fill = document.createElement('div');
    fill.className = 'camera__metricFill';
    track.append(fill);
    row.append(label, track);
    metrics.append(row);
    bars.set(key, { fill, label });
  }

  root.append(title, videoBox, metrics, readout);
  videoBox.append(overlay);
  // Видео не показываем: игроку достаточно 3D-скелета рук. Элемент
  // остаётся в DOM — детекция требует играющего <video>.
  videoBox.style.display = 'none';

  const ctx = overlay.getContext('2d');

  /**
   * Псевдо-3D скелет руки: x зеркалится, глубина (z) даёт параллакс по x,
   * размер и яркость точек — по расстоянию до камеры. Рядом с кистью —
   * подпись того, что с этой руки считывается.
   */
  const drawSkeleton = (
    points: readonly Point3[],
    color: string,
    label: string,
    labelValue: string,
  ): void => {
    if (ctx === null) return;
    if (points.length === 0) return;

    const px = (index: number): number => {
      const point = points[index];
      if (point === undefined) return 0;
      // Параллакс: z сдвигает проекцию — кисть видно в глубину.
      return mirroredX(point.x + point.z * 0.12) * overlay.width;
    };
    const py = (index: number): number => {
      const point = points[index];
      return point === undefined ? 0 : point.y * overlay.height;
    };

    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    for (const [from, to] of HAND_EDGES) {
      const a = points[from];
      const b = points[to];
      if (a === undefined || b === undefined) continue;
      ctx.globalAlpha = 0.9;
      ctx.beginPath();
      ctx.moveTo(px(from), py(from));
      ctx.lineTo(px(to), py(to));
      ctx.stroke();
    }

    for (let i = 0; i < points.length; i += 1) {
      const point = points[i];
      if (point === undefined) continue;
      ctx.globalAlpha = 0.9;
      ctx.fillStyle = color;
      ctx.beginPath();
      // Ближе к камере (z больше) — точка крупнее.
      ctx.arc(px(i), py(i), 3 + point.z * 1.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // Подпись у основания ладони: что с этой руки считывается.
    const wrist = points[0];
    if (wrist !== undefined) {
      ctx.fillStyle = 'rgba(232, 230, 227, 0.95)';
      ctx.font = '600 12px system-ui, sans-serif';
      ctx.fillText(`${label} ${labelValue}`, mirroredX(wrist.x) * overlay.width - 30, wrist.y * overlay.height + 26);
    }
  };

  /**
   * Линейка высоты справа от скелета: полосы нот в координате руки,
   * границы между ними, подсветка текущей полосы и точка руки. Верх
   * линейки — рука выше (низкая нота), низ — рука ниже (высокая).
   */
  const drawRuler = (height: number, setting: ScaleSetting): void => {
    if (ctx === null) return;
    const x = overlay.width - RULER_WIDTH - 4;
    const yTop = 6;
    const yBottom = overlay.height - 6;
    const span = yBottom - yTop;
    const yOf = (handHeight: number): number =>
      yBottom - Math.min(Math.max(handHeight, 0), 1) * span;

    ctx.fillStyle = 'rgba(16, 16, 12, 0.85)';
    ctx.fillRect(x, yTop, RULER_WIDTH, span);

    const bands = rulerBands(setting, CELLO_PITCH_SPAN);
    if (bands.length === 0) {
      // Свободный лад: непрерывная шкала без полос, только точка руки.
      ctx.fillStyle = 'rgba(232, 230, 227, 0.55)';
      ctx.font = '600 10px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('свободно', x + RULER_WIDTH / 2, yTop + 14);
      ctx.textAlign = 'left';
      return;
    }

    const current = bandAtHeight(height, setting, CELLO_PITCH_SPAN);
    for (const band of bands) {
      const yHi = yOf(band.from);
      const yLo = yOf(band.to);
      const active = current !== null && current.midi === band.midi;
      ctx.fillStyle = active ? 'rgba(122, 162, 247, 0.55)' : 'rgba(122, 162, 247, 0.13)';
      ctx.fillRect(x + 2, yHi, RULER_WIDTH - 4, Math.max(yLo - yHi, 1));
      if (yLo - yHi >= 13) {
        ctx.fillStyle = active ? 'rgba(232, 230, 227, 0.98)' : 'rgba(232, 230, 227, 0.5)';
        ctx.font = '600 10px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(band.name, x + RULER_WIDTH / 2, (yHi + yLo) / 2 + 3);
        ctx.textAlign = 'left';
      }
    }

    // Границы нот: линии, до которых нужно дойти рукой.
    ctx.strokeStyle = 'rgba(232, 230, 227, 0.4)';
    ctx.lineWidth = 1;
    for (const band of bands) {
      const y = yOf(band.to);
      if (band.to > 0) {
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + RULER_WIDTH, y);
        ctx.stroke();
      }
    }

    // Точка руки: движется по линейке вместе с рукой.
    const y = yOf(height);
    ctx.fillStyle = '#e8e6e3';
    ctx.strokeStyle = '#10100c';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x + RULER_WIDTH / 2, y, 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  };

  const render = (state: SessionState): void => {
    // Моменты кадров с рукой: по ним считается FPS детекции (T0).
    if (handMetrics(state.channels).present || handMetrics(state.channels, 'left').present) {
      frameTimes.push(performance.now());
      if (frameTimes.length > FRAME_WINDOW) frameTimes.shift();
    }

    ctx?.clearRect(0, 0, overlay.width, overlay.height);

    const bowPct = Math.round((state.channels.get('right.bowSpeed') ?? 0) * 100);
    const heightPct = Math.round((state.channels.get('left.height') ?? 0) * 100);

    drawSkeleton(state.points.get('hand.points') ?? [], '#7aa2f7', 'П · смычок', `${bowPct}%`);
    drawSkeleton(state.points.get('left.points') ?? [], '#e8e6e3', 'Л · высота', `${heightPct}%`);

    const metricsNow = handMetrics(state.channels);
    title.textContent = metricsNow.present ? 'Руки · 3D · в кадре' : 'Руки · 3D · рук нет';
    const fps = estimateFps(frameTimes);
    const setting = scale();
    const height = state.channels.get('left.height') ?? 0;
    const travel = travelToBoundaryPercent(height, setting, CELLO_PITCH_SPAN);
    const travelText = travel === null ? '' : ` · до след. ноты ${Math.round(travel)}%`;
    readout.textContent = fps === null
      ? `${handMetricsText(state.channels)}${travelText}`
      : `${handMetricsText(state.channels)}${travelText} · ${Math.round(fps)} fps`;

    drawRuler(height, setting);
  };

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
