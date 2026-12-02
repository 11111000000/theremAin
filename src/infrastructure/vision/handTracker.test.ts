import { afterEach, describe, expect, it, vi } from 'vitest';

import { createHandTracker } from '~/infrastructure/vision/handTracker';

/**
 * Мок модуля tasks-vision.
 *
 * vi.mock поднимается до импортов, поэтому всё состояние — через vi.hoisted.
 * Поведение «какой делегат падает» задаёт тест и сбрасывается в afterEach:
 * иначе один тест испортил бы следующий (модуль кешируется между тестами).
 */
const visionMock = vi.hoisted(() => {
  const landmarker = {
    detectForVideo: vi.fn(() => ({
      landmarks: [[{ x: 0.1, y: 0.2, z: 0 }]],
      handedness: [[{ categoryName: 'Right' }]],
    })),
    close: vi.fn(),
  };
  const calls = {
    wasmBase: '',
    modelPath: '',
    delegates: [] as string[],
  };
  const failing = new Set<string>();
  const mock = {
    FilesetResolver: {
      forVisionTasks: async (base: string) => {
        calls.wasmBase = base;
        return {};
      },
    },
    HandLandmarker: {
      createFromOptions: async (
        _fileset: unknown,
        options: { baseOptions: { modelAssetPath: string; delegate: string } },
      ) => {
        calls.modelPath = options.baseOptions.modelAssetPath;
        calls.delegates.push(options.baseOptions.delegate);
        if (failing.has(options.baseOptions.delegate)) {
          throw new Error(`делегат ${options.baseOptions.delegate} недоступен`);
        }
        return landmarker;
      },
    },
  };
  return {
    calls,
    landmarker,
    failDelegate: (delegate: string) => {
      failing.add(delegate);
    },
    reset: () => {
      failing.clear();
      calls.wasmBase = '';
      calls.modelPath = '';
      calls.delegates.length = 0;
      landmarker.detectForVideo.mockClear();
      landmarker.close.mockClear();
    },
    mock,
  };
});

vi.mock('@mediapipe/tasks-vision', () => ({ ...visionMock.mock }));

const video = {} as HTMLVideoElement;

afterEach(() => {
  visionMock.reset();
});

describe('handTracker', () => {
  it('ленивая загрузка идёт в локальные пути, GPU-делегат первым', async () => {
    const tracker = createHandTracker();
    const ok = await tracker.load();

    expect(ok).toBe(true);
    expect(visionMock.calls.wasmBase).toBe('/vision/wasm');
    expect(visionMock.calls.modelPath).toBe('/vision/hand_landmarker.task');
    expect(visionMock.calls.delegates).toEqual(['GPU']);
  });

  it('отказ GPU падает на CPU, а не в false', async () => {
    visionMock.failDelegate('GPU');
    const tracker = createHandTracker();

    const ok = await tracker.load();

    expect(ok).toBe(true);
    expect(visionMock.calls.delegates).toEqual(['GPU', 'CPU']);
  });

  it('полный отказ загрузки — false, и повторов больше нет', async () => {
    visionMock.failDelegate('GPU');
    visionMock.failDelegate('CPU');
    const tracker = createHandTracker();

    expect(await tracker.load()).toBe(false);
    expect(await tracker.load()).toBe(false);
    // Вторая загрузка не доходит до конструктора: провал уже запомнен.
    expect(visionMock.calls.delegates).toHaveLength(2);
  });

  it('detect до загрузки — пусто, после — landmarks из landmarker', async () => {
    const tracker = createHandTracker();
    expect(tracker.detect(video, 0)).toEqual([]);

    await tracker.load();
    const hands = tracker.detect(video, 100);
    expect(hands).toHaveLength(1);
    expect(hands[0]?.hand).toBe('right');
    expect(hands[0]?.landmarks[0]).toEqual({ x: 0.1, y: 0.2, z: 0 });
  });

  it('close закрывает landmarker и сбрасывает трекер', async () => {
    const tracker = createHandTracker();
    await tracker.load();
    tracker.close();

    expect(visionMock.landmarker.close).toHaveBeenCalled();
    // После close трекер не «битый», но и не загруженный: detect пуст.
    expect(tracker.detect(video, 200)).toEqual([]);
  });
});
