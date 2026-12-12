import { afterEach, describe, expect, it, vi } from 'vitest';

import { createCameraAdapter } from '~/infrastructure/adapters/cameraAdapter';
import type { CameraTracker } from '~/infrastructure/adapters/cameraAdapter';
import type { HandPoint } from '~/infrastructure/vision/handGeometry';
import type { AdapterContext, InputEvent } from '~/domain/bus/types';

type Listener = (time: number) => void;

/** Каноническая рука: кисть 0.2 кадра, пальцы вверх, щипок разомкнут. */
const openHand = (pinchGap = 0.3): HandPoint[] => {
  const hand: HandPoint[] = [];
  const at = (x: number, y: number): void => {
    hand.push({ x, y, z: 0 });
  };
  at(0.5, 0.6); // 0 запястье
  at(0.5, 0.44); // 1
  at(0.5, 0.48); // 2
  at(0.5, 0.52); // 3
  at(0.5 + pinchGap, 0.2); // 4 кончик большого
  for (let finger = 0; finger < 4; finger += 1) {
    at(0.5, 0.4); // MCP
    at(0.5, 0.3);
    at(0.5, 0.25);
    at(0.5, 0.2); // кончик
  }
  return hand;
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
  const getUserMedia = vi.fn(async () => stream);
  // Контейнер предпросмотра: по умолчанию его нет (страница без панели
  // камеры), но адаптер обязан спокойно это пережить.
  const documentStub = {
    createElement: vi.fn(() => video),
    getElementById: vi.fn(() => null),
  };
  vi.stubGlobal('document', documentStub);
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  vi.stubGlobal('requestAnimationFrame', (listener: Listener) => {
    frames.push(listener);
    return frames.length;
  });
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
  vi.stubGlobal('performance', { now: () => now });
  return {
    frames,
    video,
    track,
    getUserMedia,
    tick: (deltaMs: number) => {
      now += deltaMs;
      const listener = frames[frames.length - 1];
      frames.length = 0;
      listener?.(now);
    },
  };
};

const makeTracker = (
  hands: { landmarks: readonly HandPoint[]; hand: 'left' | 'right' }[][] = [],
  loadResult = true,
) => {
  const tracker: CameraTracker = {
    load: vi.fn(async () => loadResult),
    detect: vi.fn(() => hands.shift() ?? []),
    close: vi.fn(),
  };
  return tracker;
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

describe('cameraAdapter', () => {
  it('отказ камеры — тихий журнал, трекер даже не грузится', async () => {
    const env = makeEnvironment();
    env.getUserMedia.mockRejectedValue(new Error('denied'));
    const tracker = makeTracker();
    const adapter = createCameraAdapter({ tracker, faceTracker: null });
    const { ctx, logs } = makeContext();

    await adapter.start(ctx);

    expect(tracker.load).not.toHaveBeenCalled();
    expect(logs.join(' ')).toContain('доступ не выдан');
  });

  it('модель не загрузилась — камера останавливается', async () => {
    const env = makeEnvironment();
    const tracker = makeTracker([], false);
    const adapter = createCameraAdapter({ tracker, faceTracker: null });
    const { ctx, logs } = makeContext();

    await adapter.start(ctx);

    expect(logs.join(' ')).toContain('модель');
    expect(tracker.close).toHaveBeenCalled();
    expect(env.track.stop).toHaveBeenCalled();
  });

  it('кадр с рукой отдаёт оси правой руки с полной уверенностью', async () => {
    const env = makeEnvironment();
    const tracker = makeTracker([[{ landmarks: openHand(), hand: 'right' }]]);
    const adapter = createCameraAdapter({ tracker, faceTracker: null });
    const { ctx, events } = makeContext();

    await adapter.start(ctx);
    env.tick(1000);

    const byChannel = new Map(events.filter((e) => e.kind === 'axis').map((e) => {
      const axis = e as { channel: string; value: number; confidence: number };
      return [axis.channel, axis];
    }));
    expect(byChannel.get('right.height')?.confidence).toBe(1);
    expect(byChannel.get('right.depth')?.confidence).toBe(1);
    expect(byChannel.get('right.openness')?.confidence).toBe(1);
    expect(byChannel.get('right.bowSpeed')?.value).toBe(0);
    expect(byChannel.get('right.vibratoDepth')?.value).toBe(0);
    expect(byChannel.get('right.vibratoRate')?.value).toBeCloseTo(5.5, 6);
  });

  it('левая рука отдаёт свои каналы, правая — свои', async () => {
    const env = makeEnvironment();
    const tracker = makeTracker([[
      { landmarks: openHand(), hand: 'right' },
      { landmarks: openHand(), hand: 'left' },
    ]]);
    const adapter = createCameraAdapter({ tracker, faceTracker: null });
    const { ctx, events } = makeContext();

    await adapter.start(ctx);
    env.tick(1000);

    const channels = events.filter((e) => e.kind === 'axis').map((e) => (e as { channel: string }).channel);
    expect(channels).toContain('right.height');
    expect(channels).toContain('left.height');
    expect(channels).toContain('right.bowSpeed');
    expect(channels).toContain('left.vibratoDepth');
    expect(channels).toContain('left.vibratoRate');
    expect(channels).not.toContain('hand.height');
  });

  it('грейс потери: один пустой кадр не роняет руку, восемь — роняют', async () => {
    const env = makeEnvironment();
    const tracker = makeTracker([
      [{ landmarks: openHand(), hand: 'right' }],
      [], // глитч
      [{ landmarks: openHand(), hand: 'right' }],
    ]);
    const adapter = createCameraAdapter({ tracker, faceTracker: null });
    const { ctx, events } = makeContext();

    await adapter.start(ctx);
    env.tick(1000);
    env.tick(100);
    env.tick(100);

    // После глитча рука вернулась: близость не падала в ноль.
    const depths = events.filter((e) => e.kind === 'axis' && (e as { channel: string }).channel === 'right.depth');
    expect(depths.every((e) => (e as { value: number }).value > 0)).toBe(true);
  });

  it('рука ушла: после грейса близость честно падает в ноль', async () => {
    const env = makeEnvironment();
    const tracker = makeTracker([
      [{ landmarks: openHand(), hand: 'right' }],
      [], [], [], [], [], [], [], [], [],
    ]);
    const adapter = createCameraAdapter({ tracker, faceTracker: null });
    const { ctx, events } = makeContext();

    await adapter.start(ctx);
    env.tick(1000);
    for (let i = 0; i < 9; i += 1) env.tick(100);

    const depth = events.filter((e) => e.kind === 'axis' && (e as { channel: string }).channel === 'right.depth').at(-1);
    expect(depth).toMatchObject({ value: 0, confidence: 1 });
    const height = events.filter((e) => e.kind === 'axis' && (e as { channel: string }).channel === 'right.height').at(-1);
    expect(height).toMatchObject({ confidence: 0 });
  });

  it('щипок срабатывает на замыкание и на каждый кадр не повторяется', async () => {
    const env = makeEnvironment();
    const tracker = makeTracker([
      [{ landmarks: openHand(0.05), hand: 'right' }], // замкнут
      [{ landmarks: openHand(0.05), hand: 'right' }], // ещё замкнут
      [{ landmarks: openHand(0.8), hand: 'right' }], // разомкнут
      [{ landmarks: openHand(0.05), hand: 'right' }], // снова замкнут
    ]);
    const adapter = createCameraAdapter({ tracker, faceTracker: null });
    const { ctx, events } = makeContext();

    await adapter.start(ctx);
    env.tick(1000);
    env.tick(100);
    env.tick(100);
    env.tick(100);

    const pinches = events.filter((e) => e.kind === 'trigger');
    expect(pinches).toHaveLength(2);
    // Нормированный зазор 0.25: сила (0.45−0.25)/(0.45−0.15) ≈ 0.67.
    expect(pinches[0]).toMatchObject({ channel: 'right.pinch' });
    expect((pinches[0] as { strength: number }).strength).toBeCloseTo(2 / 3, 3);
  });

  it('частота детекции ограничена 60 fps: каждый 17-й мс кадр детектится', async () => {
    const env = makeEnvironment();
    const tracker = makeTracker([[{ landmarks: openHand(), hand: 'right' }]]);
    const adapter = createCameraAdapter({ tracker, faceTracker: null });
    const { ctx } = makeContext();

    await adapter.start(ctx);
    // 5 кадров с интервалом 17 мс ≥ 1/60 с — все пять детектятся.
    env.tick(17);
    env.tick(17);
    env.tick(17);
    env.tick(17);
    env.tick(17);

    expect(tracker.detect).toHaveBeenCalledTimes(5);
  });

  it('видео кладётся в контейнер предпросмотра, если он есть', async () => {
    const env = makeEnvironment();
    const container = { append: vi.fn() };
    (globalThis.document as unknown as { getElementById: ReturnType<typeof vi.fn> }).getElementById
      .mockReturnValue(container);
    const adapter = createCameraAdapter({ tracker: makeTracker(), faceTracker: null });
    const { ctx } = makeContext();

    await adapter.start(ctx);

    expect(container.append).toHaveBeenCalledWith(env.video);
  });

  it('stop глушит цикл, камеру и трекер', async () => {
    const env = makeEnvironment();
    const tracker = makeTracker([[{ landmarks: openHand(), hand: 'right' }]]);
    const adapter = createCameraAdapter({ tracker, faceTracker: null });
    const { ctx, events } = makeContext();

    await adapter.start(ctx);
    adapter.stop();
    env.tick(1000);

    expect(tracker.close).toHaveBeenCalled();
    expect(env.track.stop).toHaveBeenCalled();
    expect(env.video.srcObject).toBeNull();
    expect(events).toHaveLength(0);
  });
});

describe('cameraAdapter — горизонтальная ось руки', () => {
  it('правая рука отдаёт right.x, левая — left.x', async () => {
    const env = makeEnvironment();
    const hand21 = openHand();
    const tracker = makeTracker([
      [
        { hand: 'right' as const, landmarks: hand21 },
        { hand: 'left' as const, landmarks: hand21 },
      ],
    ]);
    const adapter = createCameraAdapter({ tracker });
    const { ctx, events } = makeContext();

    await adapter.start(ctx);
    env.tick(1000);

    const channels = events.filter((e) => e.kind === 'axis').map((e) => (e as { channel: string }).channel);
    expect(channels).toContain('right.x');
    expect(channels).toContain('left.x');
  });
});
