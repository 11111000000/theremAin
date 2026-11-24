/**
 * Сессия: режимы и оркестрация.
 *
 * Сессия — точка, где события шины превращаются в значения живых параметров:
 * событие → движок привязок → порт звука. Она не знает, что такое «высота»
 * или «уровень» в частном смысле: она держит карту каналов по именам, а что
 * показывать — решает интерфейс.
 *
 * Здесь нет ни DOM, ни Web Audio-объектов: звук доступен только через порт
 * (`SoundPort`), а разрешение на микрофон — через `navigator.mediaDevices`,
 * потому что это единственный браузерный вызов, который обязателен для
 * запуска источника.
 */

import { createBindingEngine } from '~/domain/binding/engine';
import { noteName } from '~/domain/audio/noteMath';
import type { AdapterContext, InputEvent } from '~/domain/bus/types';
import type { ParamBank, ParamId, SoundPort } from '~/domain/params/types';
import type { Registry } from '~/application/registry';

/** Нота, которую приложение держит на руках: для индикатора. */
export type SessionNote = {
  readonly midi: number;
  readonly name: string;
  readonly cents: number;
};

/** Состояние сессии: всё, что нужно интерфейсу, и ничего лишнего. */
export type SessionState = {
  readonly mode: 'idle' | 'listening';
  /** Последнее значение каждой оси по имени канала (0…1). */
  readonly channels: ReadonlyMap<string, number>;
  /** Текущая нота (по событию `mic.note`) либо null. */
  readonly note: SessionNote | null;
  /** Последние сообщения журнала (не более 50). */
  readonly log: readonly string[];
  /** Значения параметров, применённые к звуку. */
  readonly params: ReadonlyMap<ParamId, number>;
};

export type Session = {
  readonly start: () => Promise<void>;
  readonly stop: () => void;
  readonly handleEvent: (event: InputEvent) => void;
  readonly state: () => SessionState;
  readonly subscribe: (listener: (state: SessionState) => void) => () => void;
};

/**
 * Сколько сообщений журнала помнить.
 *
 * Журнал — для разбора («почему не слышно»), а не для истории: без предела он
 * только растёт и съедает память вкладки.
 */
const LOG_LIMIT = 50;

/**
 * Спросить микрофон и сразу отпустить дорожки.
 *
 * Дорожки останавливаются немедленно: звук забирает сам захват, а второй
 * включённый микрофон — это зелёный индикатор, который горит, когда его не
 * просят, и микрофон, который звучит в колонки.
 *
 * Отказ — не ошибка приложения: инструмент остаётся рабочим, просто без
 * этого источника.
 */
const requestMicrophonePermission = async (): Promise<boolean> => {
  const mediaDevices = globalThis.navigator?.mediaDevices;
  if (!mediaDevices) return false;
  try {
    const stream = await mediaDevices.getUserMedia({ audio: true });
    for (const track of stream.getTracks()) track.stop();
    return true;
  } catch {
    return false;
  }
};

/** Текст ошибки: ошибка может быть чем угодно, а в журнал идёт строка. */
const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * Создать сессию.
 *
 * @param registry источники и привязки: сессия не знает, какие они
 * @param port     звук: единственный способ изменить живой параметр
 * @param params   банк параметров: движок привязок приводит значения к его
 *                 диапазонам
 */
export const createSession = (deps: {
  readonly registry: Registry;
  readonly port: SoundPort;
  readonly params: ParamBank;
}): Session => {
  const { registry, port, params } = deps;
  const engine = createBindingEngine(registry.bindings, params);

  let mode: 'idle' | 'listening' = 'idle';
  const channels = new Map<string, number>();
  const applied = new Map<ParamId, number>();
  const log: string[] = [];
  let note: SessionNote | null = null;
  const listeners = new Set<(state: SessionState) => void>();

  const snapshot = (): SessionState => ({
    mode,
    channels: new Map(channels),
    note,
    log: [...log],
    params: new Map(applied),
  });

  let current = snapshot();

  /** Уведомить подписчиков: состояние изменилось. */
  const publish = (): void => {
    current = snapshot();
    // Копия набора: подписчик может отписаться прямо во время уведомления.
    for (const listener of [...listeners]) listener(current);
  };

  /** Записать в журнал и показать это подписчикам. */
  const appendLog = (message: string): void => {
    log.push(message);
    if (log.length > LOG_LIMIT) log.splice(0, log.length - LOG_LIMIT);
    publish();
  };

  const handleEvent = (event: InputEvent): void => {
    if (event.kind === 'axis') {
      channels.set(event.channel, event.value);
      // Диапазон канала нужен движку: без него ось считается уже приведённой
      // к 0…1, а у биполярного канала это сдвинуло бы ноль в край шкалы.
      const resolutions = engine.apply(event, registry.axisRange(event.channel));
      for (const resolution of resolutions) {
        port.applyParam(resolution.paramId, resolution.value);
        applied.set(resolution.paramId, resolution.value);
      }
      publish();
      return;
    }

    if (event.kind === 'note') {
      note = { midi: event.midi, name: noteName(event.midi), cents: event.cents };
      publish();
      return;
    }

    // Триггер в M1 ничего не делает: ритм — M2. Но он и не должен ронять
    // сессию: удар приходит по каждому кадру, и падение на нём остановило бы
    // весь инструмент.
  };

  const start = async (): Promise<void> => {
    const ctx: AdapterContext = {
      // Время — из звуковых часов: два разных счётчика в одном приложении
      // означают, что событие пришло «не вовремя» относительно звука.
      nowMs: () => port.nowMs(),
      emit: (event) => {
        handleEvent(event);
      },
      requestPermission: requestMicrophonePermission,
      log: (message) => {
        appendLog(message);
      },
    };

    for (const adapter of registry.adapters) {
      try {
        await adapter.start(ctx);
      } catch (error) {
        // Отказ в разрешении или сбой захвата не должны ронять сессию:
        // инструмент остаётся включённым, а причина — в журнале.
        appendLog(`Источник «${adapter.title}»: не удалось запустить — ${errorText(error)}`);
      }
    }

    mode = 'listening';
    publish();
  };

  const stop = (): void => {
    for (const adapter of registry.adapters) {
      try {
        adapter.stop();
      } catch (error) {
        appendLog(`Источник «${adapter.title}»: не удалось остановить — ${errorText(error)}`);
      }
    }
    mode = 'idle';
    publish();
  };

  const subscribe = (listener: (state: SessionState) => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  return {
    start,
    stop,
    handleEvent,
    state: () => current,
    subscribe,
  };
};
