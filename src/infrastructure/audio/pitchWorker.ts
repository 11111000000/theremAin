/// <reference lib="webworker" />

/**
 * Клей воркера детекции высоты.
 *
 * Почему отдельный файл
 * ----------------------
 * Воркер — это отдельный поток с отдельным бандлом. Всё, что можно
 * проверить без браузера, вынесено в `pitchCore.ts`; здесь остаётся только
 * подписка на сообщения. Именно поэтому этот модуль нельзя импортировать в
 * обычный тест без заглушки: `self` в Node не существует.
 *
 * Почему подписка оформлена так
 * ----------------------------
 * `self` есть и в окне браузера (`self === window`), и в воркере. Подписаться
 * на `message` в окне — значит слушать чужие сообщения от iframe и в лучшем
 * случае ничего не делать, а в худшем — повесить обработчик на главном
 * потоке. Поэтому область воркера опознаётся по `importScripts`: этот API
 * есть только у `WorkerGlobalScope`.
 *
 * В Node (vitest) `globalThis.self` не существует — импорт модуля ничего не
 * регистрирует и не падает.
 */

import { handlePitchRequest, initialPitchState } from './pitchCore';
import type { PitchRequest, PitchResponse } from './pitchCore';

/**
 * Структурный тип области воркера.
 *
 * Нам не нужен весь `DedicatedWorkerGlobalScope` — нужны только три вещи:
 * подписка на сообщения, отправка ответа и признак «это воркер».
 */
type WorkerScopeLike = {
  readonly importScripts?: unknown;
  readonly postMessage?: (message: PitchResponse) => void;
  readonly addEventListener?: (
    type: string,
    listener: (event: MessageEvent<PitchRequest>) => void,
  ) => void;
  readonly constructor?: { readonly name?: string };
};

/**
 * Найти область воркера; null — мы не в воркере (например, в Node).
 */
const detectWorkerScope = (): WorkerScopeLike | null => {
  const scope: unknown = (globalThis as { self?: unknown }).self;
  if (scope === undefined || scope === null) return null;
  const candidate = scope as WorkerScopeLike;
  const scopeName = candidate.constructor?.name ?? '';
  const looksLikeWorker = typeof candidate.importScripts === 'function'
    || scopeName === 'DedicatedWorkerGlobalScope'
    || scopeName === 'SharedWorkerGlobalScope'
    || scopeName === 'WorkerGlobalScope';
  if (!looksLikeWorker) return null;
  if (typeof candidate.postMessage !== 'function') return null;
  if (typeof candidate.addEventListener !== 'function') return null;
  return candidate;
};

const workerScope = detectWorkerScope();

if (workerScope !== null) {
  const state = initialPitchState();
  const deps = {
    reply: (message: PitchResponse): void => {
      workerScope.postMessage?.(message);
    },
  };
  const handler = (event: MessageEvent<PitchRequest>): void => {
    handlePitchRequest(event.data, deps, state);
  };
  workerScope.addEventListener?.('message', handler);
}
