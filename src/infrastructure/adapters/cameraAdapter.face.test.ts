import { afterEach, describe, expect, it, vi } from 'vitest';

import { createCameraAdapter } from '~/infrastructure/adapters/cameraAdapter';
import type { CameraFaceTracker } from '~/infrastructure/adapters/cameraAdapter';
import type { HandPoint } from '~/infrastructure/vision/handGeometry';
import type { FacePoint } from '~/infrastructure/vision/faceGeometry';
import type { AdapterContext, InputEvent } from '~/domain/bus/types';

type Listener = () => void;

/** Каноническая рука: кисть 0.2 кадра. */
const openHand = (): HandPoint[] => {
  const hand: HandPoint[] = [];
  const at = (x: number, y: number): void => {
    hand.push({ x, y, z: 0 });
  };
  at(0.5, 0.6);
  for (let finger = 0; finger < 5; finger += 1) {
    at(0.5, 0.44);
    at(0.5, 0.4);
    at(0.5, 0.3);
    at(0.5, 0.2);
  }
  return hand;
};

/** Лицо с линией глаз под наклоном (левый уголок на leftY). */
const face = (leftY: number, blink = 0): FacePoint[] => {
  const points: FacePoint[] = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
  points[33] = { x: 0.4, y: 0.5, z: 0 };
  points[263] = { x: 0.6, y: leftY, z: 0 };
  void blink;
  return points;
};

const makeEnvironment = () => {
  const frames: Listener[] = [];
  let now = 0;
  const video = {
    muted: false,
    playsInline: false,
    srcObject: null,
    play: vi.fn(async () => undefined),
  };
  const track = { stop: vi.fn() };
  const stream = { getTracks: () => [track] };
  vi.stubGlobal('document', { createElement: vi.fn(() => video), getElementById: () => null });
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn(async () => stream) } });
  vi.stubGlobal('requestAnimationFrame', (listener: Listener) => {
    frames.push(listener);
    return frames.length;
  });
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
  vi.stubGlobal('performance', { now: () => now });
  return {
    track,
    video,
    tick: (deltaMs: number) => {
      now += deltaMs;
      const listener = frames[frames.length - 1];
      frames.length = 0;
      listener?.();
    },
  };
};

const makeHandTracker = () => ({
  load: vi.fn(async () => true),
  detect: vi.fn(() => [{ landmarks: openHand(), hand: 'right' as const }]),
  close: vi.fn(),
});

const makeFaceTracker = (detections: readonly (readonly FacePoint[] | null)[]) => {
  let index = 0;
  const faceTracker: CameraFaceTracker = {
    load: vi.fn(async () => true),
    detect: vi.fn(() => {
      const landmarks = detections[index];
      index += 1;
      if (landmarks === undefined || landmarks === null) return null;
      // Моргание кодируется значением y левого глаза: < 0.3 — глаза закрыты.
      const leftEye = landmarks[263];
      const blink = leftEye !== undefined && leftEye.y < 0.3 ? 0.9 : 0.1;
      return { landmarks, blink };
    }),
    close: vi.fn(),
  };
  return faceTracker;
};

const makeContext = (): {
  readonly ctx: AdapterContext;
  readonly events: InputEvent[];
  readonly logs: string[];
} => {
  const events: InputEvent[] = [];
  const logs: string[] = [];
  return {
    events,
    logs,
    ctx: {
      nowMs: () => 5000,
      emit: (event) => {
        events.push(event);
      },
      requestPermission: async () => true,
      log: (message) => {
        logs.push(message);
      },
    },
  };
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('cameraAdapter — лицо', () => {
  it('наклон головы отдаётся осью с полной уверенностью', async () => {
    const env = makeEnvironment();
    const adapter = createCameraAdapter({
      tracker: makeHandTracker(),
      faceTracker: makeFaceTracker([face(0.6)]),
    });
    const { ctx, events } = makeContext();

    await adapter.start(ctx);
    env.tick(500);

    const tilt = events.find(
      (e) => e.kind === 'axis' && (e as { channel: string }).channel === 'face.tilt',
    );
    expect(tilt).toBeDefined();
    expect((tilt as { confidence: number }).confidence).toBe(1);
  });

  it('моргание — триггер один раз на пересечение порога', async () => {
    const env = makeEnvironment();
    const adapter = createCameraAdapter({
      tracker: makeHandTracker(),
      faceTracker: makeFaceTracker([
        face(0.5), // открыто
        face(0.2), // моргнул
        face(0.2), // ещё закрыт — без повтора
        face(0.5), // разомкнулся
        face(0.2), // снова моргнул
      ]),
    });
    const { ctx, events } = makeContext();

    await adapter.start(ctx);
    for (let i = 0; i < 5; i += 1) env.tick(100);

    const blinks = events.filter(
      (e) => e.kind === 'trigger' && (e as { channel: string }).channel === 'face.blink',
    );
    expect(blinks).toHaveLength(2);
  });

  it('лицо пропало — presence 0 после грейс-кадров', async () => {
    const env = makeEnvironment();
    const adapter = createCameraAdapter({
      tracker: makeHandTracker(),
      faceTracker: makeFaceTracker([face(0.5), ...Array.from({ length: 10 }, () => null)]),
    });
    const { ctx, events } = makeContext();

    await adapter.start(ctx);
    env.tick(500); // лицо есть
    for (let i = 0; i < 9; i += 1) env.tick(100); // грейс исчерпан

    const presence = events
      .filter((e) => (e as { channel?: string }).channel === 'face.presence')
      .at(-1);
    expect(presence).toMatchObject({ value: 0, confidence: 1 });
  });

  it('модель лица не загрузилась — руки работают, лицо выключено', async () => {
    const env = makeEnvironment();
    const faceTracker: CameraFaceTracker = {
      load: vi.fn(async () => false),
      detect: vi.fn(() => null),
      close: vi.fn(),
    };
    const adapter = createCameraAdapter({
      tracker: makeHandTracker(),
      faceTracker,
    });
    const { ctx, events, logs } = makeContext();

    await adapter.start(ctx);
    env.tick(500);

    expect(logs.join(' ')).toContain('модель лица недоступна');
    expect(faceTracker.close).toHaveBeenCalled();
    // Руки продолжают: события оси руки есть.
    expect(events.some((e) => (e as { channel: string }).channel === 'right.height')).toBe(true);
  });
});
