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

/** Метрики ладони из осей камеры. */
export type HandMetrics = {
  readonly height: number;
  readonly depth: number;
  readonly openness: number;
  /** Рука в кадре (уверенность > 0). */
  readonly present: boolean;
};

/** Прочитать метрики из осей сессии. */
export const handMetrics = (channels: ReadonlyMap<string, number>): HandMetrics => ({
  height: channels.get('hand.height') ?? 0,
  depth: channels.get('hand.depth') ?? 0,
  openness: channels.get('hand.openness') ?? 0,
  present: (channels.get('hand.presence') ?? 0) > 0,
});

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

  const bars = new Map<string, { fill: HTMLDivElement; label: HTMLElement }>();
  for (const [key, text] of [
    ['hand.height', 'высота'],
    ['hand.depth', 'близость'],
    ['hand.openness', 'раскрытие'],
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

  root.append(title, videoBox, metrics);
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
    drawSkeleton(state.points.get('hand.points') ?? []);
    const metricsNow = handMetrics(state.channels);
    for (const [key, bar] of bars) {
      const value = metricsNow[key as keyof typeof metricsNow];
      const shown = typeof value === 'number' ? value : 0;
      bar.fill.style.width = `${Math.round(Math.min(Math.max(shown, 0), 1) * 100)}%`;
    }
    title.textContent = metricsNow.present ? 'Камера · рука в кадре' : 'Камера · руки нет';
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
