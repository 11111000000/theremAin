import { afterEach, describe, expect, it, vi } from 'vitest';

import { createFaceTracker } from '~/infrastructure/vision/faceTracker';

/**
 * Мок модуля tasks-vision: делегаты и blendshapes под контролем теста.
 * vi.mock поднимается до импортов, состояние — через vi.hoisted.
 */
const visionMock = vi.hoisted(() => {
  const landmarker = {
    detectForVideo: vi.fn(() => ({
      faceLandmarks: [[{ x: 0.4, y: 0.5, z: 0 }]],
      faceBlendshapes: [{ categories: [{ categoryName: 'eyeBlinkLeft', score: 0.9 }, { categoryName: 'eyeBlinkRight', score: 0.7 }] }],
    })),
    close: vi.fn(),
  };
  const calls = { wasmBase: '', modelPath: '', delegates: [] as string[], failing: new Set<string>() };
  const mock = {
    FilesetResolver: {
      forVisionTasks: async (base: string) => {
        calls.wasmBase = base;
        return {};
      },
    },
    FaceLandmarker: {
      createFromOptions: async (
        _fileset: unknown,
        options: { baseOptions: { modelAssetPath: string; delegate: string }; outputFaceBlendshapes: boolean },
      ) => {
        calls.modelPath = options.baseOptions.modelAssetPath;
        calls.delegates.push(options.baseOptions.delegate);
        if (calls.failing.has(options.baseOptions.delegate)) {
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
      calls.failing.add(delegate);
    },
    reset: () => {
      calls.failing.clear();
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

describe('faceTracker', () => {
  it('загрузка: локальные пути, модель лица, blendshapes включены, GPU первым', async () => {
    const tracker = createFaceTracker();
    const ok = await tracker.load();

    expect(ok).toBe(true);
    expect(visionMock.calls.wasmBase).toBe('/vision/wasm');
    expect(visionMock.calls.modelPath).toBe('/vision/face_landmarker.task');
    expect(visionMock.calls.delegates).toEqual(['GPU']);
  });

  it('отказ GPU падает на CPU', async () => {
    visionMock.failDelegate('GPU');
    const tracker = createFaceTracker();

    expect(await tracker.load()).toBe(true);
    expect(visionMock.calls.delegates).toEqual(['GPU', 'CPU']);
  });

  it('полный отказ — false и без повторных попыток', async () => {
    visionMock.failDelegate('GPU');
    visionMock.failDelegate('CPU');
    const tracker = createFaceTracker();

    expect(await tracker.load()).toBe(false);
    expect(await tracker.load()).toBe(false);
    expect(visionMock.calls.delegates).toHaveLength(2);
  });

  it('detect: моргание — среднее двух глаз blendshapes', async () => {
    const tracker = createFaceTracker();
    expect(tracker.detect(video, 0)).toBeNull();

    await tracker.load();
    const face = tracker.detect(video, 100);
    expect(face?.landmarks[0]).toEqual({ x: 0.4, y: 0.5, z: 0 });
    expect(face?.blink).toBeCloseTo(0.8, 5);
  });

  it('close закрывает landmarker', async () => {
    const tracker = createFaceTracker();
    await tracker.load();
    tracker.close();

    expect(visionMock.landmarker.close).toHaveBeenCalled();
    expect(tracker.detect(video, 200)).toBeNull();
  });
});
