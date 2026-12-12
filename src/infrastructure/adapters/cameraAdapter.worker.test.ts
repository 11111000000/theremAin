import { afterEach, describe, expect, it, vi } from 'vitest';

import { createCameraAdapter } from '~/infrastructure/adapters/cameraAdapter';
import type { CameraTracker } from '~/infrastructure/adapters/cameraAdapter';
import type { CameraDetection, CameraWorkerClient } from '~/infrastructure/vision/cameraWorkerClient';
import type { AdapterContext } from '~/domain/bus/types';

type Listener = (time: number) => void;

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
  const framesCreated: { close: () => void }[] = [];

  vi.stubGlobal('document', {
    createElement: vi.fn(() => video),
    getElementById: vi.fn(() => null),
  });
  vi.stubGlobal('Worker', class {});
  vi.stubGlobal('OffscreenCanvas', class {});
  vi.stubGlobal('navigator', {
    mediaDevices: { getUserMedia: vi.fn(async () => stream) },
  });
  vi.stubGlobal('requestAnimationFrame', (listener: Listener) => {
    frames.push(listener);
    return frames.length;
  });
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
  vi.stubGlobal('performance', { now: () => now });
  vi.stubGlobal('createImageBitmap', vi.fn(async () => {
    const frame = { close: vi.fn() };
    framesCreated.push(frame);
    return frame;
  }));

  return {
    framesCreated,
    tick: (deltaMs: number) => {
      now += deltaMs;
      const listener = frames.at(-1);
      frames.length = 0;
      listener?.(now);
    },
  };
};

const makeTracker = (): CameraTracker => ({
  load: vi.fn(async () => true),
  detect: vi.fn(() => []),
  close: vi.fn(),
});

const makeWorkerClient = () => {
  let pending: ((detection: CameraDetection) => void) | null = null;
  let requests = 0;
  const client: CameraWorkerClient = {
    load: vi.fn(async () => ({ handLoaded: true, faceLoaded: false })),
    detect: vi.fn((_frame: ImageBitmap, timestampMs: number) => new Promise<CameraDetection>((resolve) => {
      requests += 1;
      pending = () => resolve({ hands: [], face: null });
      void timestampMs;
    })),
    close: vi.fn(),
  };
  return {
    client,
    requests: () => requests,
    resolve: () => {
      pending?.({ hands: [], face: null });
      pending = null;
    },
  };
};

const makeContext = () => {
  const logs: string[] = [];
  const context: AdapterContext = {
    nowMs: () => 100,
    emit: () => undefined,
    requestPermission: async () => true,
    log: (message: string) => {
      logs.push(message);
    },
  };
  return { context, logs };
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('cameraAdapter — воркер', () => {
  it('не отправляет новый кадр, пока предыдущий обрабатывается', async () => {
    const env = makeEnvironment();
    const worker = makeWorkerClient();
    const adapter = createCameraAdapter({
      tracker: makeTracker(),
      faceTracker: null,
      workerFactory: () => worker.client,
    });
    const { context, logs } = makeContext();

    await adapter.start(context);
    env.tick(100);
    await vi.waitFor(() => expect(worker.requests()).toBe(1));
    env.tick(100);
    expect(worker.requests()).toBe(1);
    expect(env.framesCreated).toHaveLength(1);

    worker.resolve();
    await vi.waitFor(() => expect(env.framesCreated[0]?.close).toHaveBeenCalled());
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    env.tick(100);
    expect(worker.requests()).toBe(2);
    expect(env.framesCreated).toHaveLength(2);
    expect(logs).toEqual([]);
  });
});
