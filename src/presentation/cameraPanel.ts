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

export type CameraPanelOptions = {
  readonly session: Session;
};

export type CameraPanel = {
  readonly element: HTMLElement;
  readonly destroy: () => void;
};

/** Ширина панели, px: кадр камеры 4:3. */
const VIDEO_WIDTH = 240;
const VIDEO_HEIGHT = 180;

/** Сколько кадров помнит FPS-оценка: ~2 секунды при 30 fps. */
const FRAME_WINDOW = 60;

/** Моменты кадров с рукой для оценки FPS (T0). */
const frameTimes: number[] = [];

/** Создать панель камеры над сессией. */
export const createCameraPanel = (options: CameraPanelOptions): CameraPanel => {
  const { session } = options;

  const root = document.createElement('div');
  root.className = 'camera';

  const title = document.createElement('div');
  title.className = 'camera__title';
  title.textContent = 'Камера';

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

  const ctx = overlay.getContext('2d');

  const drawSkeleton = (points: readonly Point3[]): void => {
    if (ctx === null) return;
    ctx.clearRect(0, 0, overlay.width, overlay.height);
    if (points.length === 0) return;

    const px = (index: number): number => {
      const point = points[index];
      return point === undefined ? 0 : mirroredX(point.x) * overlay.width;
    };
    const py = (index: number): number => {
      const point = points[index];
      return point === undefined ? 0 : point.y * overlay.height;
    };

    ctx.strokeStyle = 'rgba(232, 230, 227, 0.85)';
    ctx.lineWidth = 2;
    for (const [from, to] of HAND_EDGES) {
      ctx.beginPath();
      ctx.moveTo(px(from), py(from));
      ctx.lineTo(px(to), py(to));
      ctx.stroke();
    }

    ctx.fillStyle = '#e8e6e3';
    for (let i = 0; i < points.length; i += 1) {
      ctx.beginPath();
      ctx.arc(px(i), py(i), 2.6, 0, Math.PI * 2);
      ctx.fill();
    }
  };

  const render = (state: SessionState): void => {
    // Моменты кадров с рукой: по ним считается FPS детекции (T0).
    if (handMetrics(state.channels).present || handMetrics(state.channels, 'left').present) {
      frameTimes.push(performance.now());
      if (frameTimes.length > FRAME_WINDOW) frameTimes.shift();
    }
    drawSkeleton(state.points.get('hand.points') ?? []);
    drawSkeleton(state.points.get('left.points') ?? []);
    const metricsNow = handMetrics(state.channels);
    const leftMetrics = handMetrics(state.channels, 'left');
    for (const [key, bar] of bars) {
      const metrics = key.startsWith('right.') ? metricsNow : leftMetrics;
      const value = metrics[key.replace(/^(right|left)\./, '') as keyof typeof metrics];
      const shown = typeof value === 'number' ? value : 0;
      bar.fill.style.width = `${Math.round(Math.min(Math.max(shown, 0), 1) * 100)}%`;
    }
    title.textContent = metricsNow.present ? 'Камера · рука в кадре' : 'Камера · руки нет';
    const fps = estimateFps(frameTimes);
    readout.textContent = fps === null
      ? handMetricsText(state.channels)
      : `${handMetricsText(state.channels)} · ${Math.round(fps)} fps`;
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
