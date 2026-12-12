import type {
  CameraWorkerRequest,
  CameraWorkerResponse,
  CameraWorkerSuccess,
} from '~/infrastructure/vision/cameraDetectionWorker';
import type { TrackedHand } from '~/infrastructure/vision/handTracker';
import type { TrackedFace } from '~/infrastructure/vision/faceTracker';

export type CameraDetection = {
  readonly hands: readonly TrackedHand[];
  readonly face: TrackedFace | null;
};

export type CameraWorkerLoadResult = {
  readonly handLoaded: boolean;
  readonly faceLoaded: boolean;
};

export type CameraWorkerClient = {
  readonly load: (faceEnabled: boolean) => Promise<CameraWorkerLoadResult>;
  readonly detect: (frame: ImageBitmap, timestampMs: number) => Promise<CameraDetection>;
  readonly close: () => void;
};

type Pending = {
  resolve: (response: CameraWorkerSuccess) => void;
  reject: (error: Error) => void;
};

type CameraWorkerPendingRequest = Extract<CameraWorkerRequest, { readonly id: number }>;

export const supportsCameraWorker = (): boolean =>
  typeof Worker !== 'undefined'
  && typeof OffscreenCanvas !== 'undefined'
  && typeof createImageBitmap === 'function';

export const createCameraWorkerClient = (): CameraWorkerClient => {
  const worker = new Worker(
    new URL('./cameraDetectionWorker.ts', import.meta.url),
    { type: 'module', name: 'theremain-camera-detector' },
  );
  const pending = new Map<number, Pending>();
  let nextRequestId = 1;
  let closed = false;

  worker.onmessage = (event: MessageEvent<CameraWorkerResponse>) => {
    const response = event.data;
    const request = pending.get(response.id);
    if (request === undefined) return;
    pending.delete(response.id);
    if (response.type === 'success') {
      request.resolve(response);
      return;
    }
        request.reject(new Error(response.message));
  };

  worker.onerror = () => {
    for (const request of pending.values()) {
      request.reject(new Error('camera worker failed'));
    }
    pending.clear();
  };

  const request = (message: CameraWorkerPendingRequest) => {
    return new Promise<CameraWorkerSuccess>((resolve, reject) => {
      pending.set(message.id, { resolve, reject });
      worker.postMessage(message);
    });
  };

  return {
    load: async (faceEnabled: boolean) => {
      const id = nextRequestId;
      nextRequestId += 1;
      try {
        const response = await request({ type: 'load', id, face: faceEnabled });
        return { handLoaded: true, faceLoaded: response.faceReady };
      } catch {
        return { handLoaded: false, faceLoaded: false };
      }
    },

    detect: (frame: ImageBitmap, timestampMs: number) => {
      const id = nextRequestId;
      nextRequestId += 1;
      const response = request({ type: 'detect', id, frame, timestampMs });
      return response.then((result) => ({
        hands: result.hands,
        face: result.face,
      }));
    },

    close: () => {
      if (closed) return;
      closed = true;
      for (const request of pending.values()) {
        request.reject(new Error('camera worker closed'));
      }
      pending.clear();
      worker.postMessage({ type: 'close' });
      worker.terminate();
    },
  };
};
