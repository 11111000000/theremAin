import { createFaceTracker } from '~/infrastructure/vision/faceTracker';
import { createHandTracker } from '~/infrastructure/vision/handTracker';
import type { TrackedHand } from '~/infrastructure/vision/handTracker';
import type { TrackedFace } from '~/infrastructure/vision/faceTracker';

export type CameraWorkerLoadMessage = {
  readonly type: 'load';
  readonly id: number;
  readonly face: boolean;
};

export type CameraWorkerDetectMessage = {
  readonly type: 'detect';
  readonly id: number;
  readonly frame: ImageBitmap;
  readonly timestampMs: number;
};

export type CameraWorkerCloseMessage = {
  readonly type: 'close';
};

export type CameraWorkerRequest =
  | CameraWorkerLoadMessage
  | CameraWorkerDetectMessage
  | CameraWorkerCloseMessage;

export type CameraWorkerSuccess = {
  readonly type: 'success';
  readonly id: number;
  readonly hands: readonly TrackedHand[];
  readonly face: TrackedFace | null;
  readonly faceReady: boolean;
};

export type CameraWorkerFailure = {
  readonly type: 'failure';
  readonly id: number;
  readonly message: string;
};

export type CameraWorkerResponse = CameraWorkerSuccess | CameraWorkerFailure;

const handTracker = createHandTracker();
const faceTracker = createFaceTracker();

const respond = (response: CameraWorkerResponse): void => {
  self.postMessage(response);
};

self.onmessage = async (event: MessageEvent<CameraWorkerRequest>) => {
  const message = event.data;
  if (message.type === 'close') {
    handTracker.close();
    faceTracker.close();
    return;
  }

  if (message.type === 'load') {
    try {
      const handLoaded = await handTracker.load();
      if (!handLoaded) throw new Error('hand model unavailable');

      if (message.face) await faceTracker.load();
      const faceReady = message.face ? await faceTracker.load() : false;
      respond({
        type: 'success',
        id: message.id,
        hands: [],
        face: null,
        faceReady,
      });
      return;
    } catch (error) {
      respond({
        type: 'failure',
        id: message.id,
        message: error instanceof Error ? error.message : 'worker load failed',
      });
    }
  }

  if (message.type === 'detect') {
    const { frame, id, timestampMs } = message;
    try {
      const hands = handTracker.detect(frame, timestampMs);
      const face = faceTracker.detect(frame, timestampMs);
      respond({ type: 'success', id, hands, face, faceReady: false });
    } catch (error) {
      respond({
        type: 'failure',
        id,
        message: error instanceof Error ? error.message : 'worker detection failed',
      });
    } finally {
      frame.close();
    }
  }
};
