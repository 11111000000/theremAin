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
 *
 * Три решения, без которых инструмент врёт
 * -----------------------------------------
 * 1. Старт асинхронный, а режим переключается ДО его конца ('starting').
 *    Иначе двойной клик по кнопке запускает микрофон дважды: один захват
 *    перезатрёт другой, а `stop()` закроет только один — и вкладка останется
 *    с зелёным индикатором микрофона и звуком в колонках.
 * 2. Индикатор ноты живёт на оси высоты, а не на событии закрытия ноты:
 *    событие приходит уже после того, как свист закончился, и индикатор
 *    показывал бы либо «—» во время свиста, либо навсегда застывшую ноту.
 * 3. Публикация состояния склеивается в кадр: оси приходят десятками в
 *    секунду по каждому каналу, а перерисовка на каждое событие съедала бы
 *    кадры браузера.
 */

import { createBindingEngine } from '~/domain/binding/engine';
import { centsFromMidi, noteName, unitToMidi } from '~/domain/audio/noteMath';
import type { AdapterContext, AxisEvent, InputEvent } from '~/domain/bus/types';
import type { ParamBank, ParamId, SoundPort } from '~/domain/params/types';
import type { Registry } from '~/application/registry';

/** Нота, которую приложение держит на руках: для индикатора. */
export type SessionNote = {
  readonly midi: number;
  readonly name: string;
  readonly cents: number;
};

/**
 * Закрытая нота: она прозвучала целиком, поэтому у неё есть длительность.
 *
 * Это не индикатор: индикатор показывает текущую высоту, а здесь — что
 * действительно прозвучало (для ритма и разбора, M2).
 */
export type ClosedNote = {
  readonly midi: number;
  readonly name: string;
  readonly cents: number;
  readonly startMs: number;
  readonly durationMs: number;
  readonly vibratoCents: number;
};

/**
 * Режим сессии.
 *
 * `starting` — запуск идёт: источники ещё не готовы, но процесс уже
 * начался. Без этого режима двойной клик запускает микрофон дважды.
 */
export type SessionMode = 'idle' | 'starting' | 'listening';

/** Состояние сессии: всё, что нужно интерфейсу, и ничего лишнего. */
export type SessionState = {
  readonly mode: SessionMode;
  /** Последнее значение каждой оси по имени канала (0…1). */
  readonly channels: ReadonlyMap<string, number>;
  /** Текущая нота (по оси высоты) либо null. */
  readonly note: SessionNote | null;
  /** Последние закрытые ноты (не более NOTES_LIMIT). */
  readonly notes: readonly ClosedNote[];
  /** Последние сообщения журнала (не более 50). */
  readonly log: readonly string[];
  /** Значения параметров, применённых к звуку. */
  readonly params: ReadonlyMap<ParamId, number>;
};

/**
 * Планировщик публикаций: когда показать следующее состояние.
 *
 * Оси приходят десятками в секунду по каждому каналу, а индикатору незачем
 * перерисовываться на каждое из них. Планировщик склеивает события в один
 * кадр: состояние обновляется сразу, а подписчики видят его не чаще одного
 * раза за кадр.
 */
export type SessionScheduler = {
  readonly schedule: (task: () => void) => void;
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
 * Сколько закрытых нот помнить.
 *
 * Ноты закрываются на каждом переходе между нотами, а список нужен для
 * ритма (M2): без предела он рос бы всю сессию.
 */
const NOTES_LIMIT = 20;

/**
 * Кадр по умолчанию, мс.
 *
 * Вспомогательная величина для браузеров без `requestAnimationFrame`: там
 * кадром считаем 16 мс.
 */
const FRAME_MS = 16;

/**
 * Планировщик по умолчанию: кадр браузера.
 *
 * `requestAnimationFrame` — правильный выбор: он и есть «кадр», и он молчит
 * в фоновой вкладке вместе с отрисовкой (там индикатор всё равно не виден).
 */
const defaultScheduler: SessionScheduler = {
  schedule: (task) => {
    if (typeof globalThis.requestAnimationFrame === 'function') {
      globalThis.requestAnimationFrame(() => task());
      return;
    }
    globalThis.setTimeout(task, FRAME_MS);
  },
};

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
 * @param registry  источники и привязки: сессия не знает, какие они
 * @param port      звук: единственный способ изменить живой параметр
 * @param params    банк параметров: движок привязок приводит значения к его
 *                  диапазонам
 * @param scheduler когда публиковать состояние; по умолчанию — кадр
 *                  браузера
 */
export const createSession = (deps: {
  readonly registry: Registry;
  readonly port: SoundPort;
  readonly params: ParamBank;
  readonly scheduler?: SessionScheduler;
}): Session => {
  const { registry, port, params } = deps;
  const scheduler = deps.scheduler ?? defaultScheduler;
  const engine = createBindingEngine(registry.bindings, params);

  let mode: SessionMode = 'idle';
  const channels = new Map<string, number>();
  const applied = new Map<ParamId, number>();
  const log: string[] = [];
  const notes: ClosedNote[] = [];
  let note: SessionNote | null = null;
  const listeners = new Set<(state: SessionState) => void>();
  /** Публикация уже запланирована: следующая не нужна. */
  let publishScheduled = false;
  /**
   * Номер попытки запуска.
   *
   * Остановка увеличивает его, и незавершённый старт понимает, что его
   * отменили: без этого сессия перешла бы в «слушает» уже без источника.
   */
  let startEpoch = 0;
  /** Запуск, который ещё идёт: его надо дождаться перед следующим. */
  let pendingStart: Promise<void> | null = null;

  const snapshot = (): SessionState => ({
    mode,
    channels: new Map(channels),
    note,
    notes: [...notes],
    log: [...log],
    params: new Map(applied),
  });

  let current = snapshot();

  /** Разослать состояние подписчикам. */
  const publishNow = (): void => {
    current = snapshot();
    // Копия набора: подписчик может отписаться прямо во время уведомления.
    for (const listener of [...listeners]) listener(current);
  };

  /**
   * Запланировать публикацию: не чаще одного за кадр.
   *
   * Частые события (оси) склеиваются: индикатору незачем перерисовываться
   * на каждый кадр микрофона, а показывать устаревшую ноту он и так не
   * должен.
   */
  const publishSoon = (): void => {
    if (publishScheduled) return;
    publishScheduled = true;
    scheduler.schedule(() => {
      publishScheduled = false;
      publishNow();
    });
  };

  /** Записать в журнал и показать это подписчикам. */
  const appendLog = (message: string): void => {
    log.push(message);
    if (log.length > LOG_LIMIT) log.splice(0, log.length - LOG_LIMIT);
    publishNow();
  };

  /**
   * Обновить индикатор ноты по оси высоты.
   *
   * Шкалу оси объявляет адаптер, поэтому сессия не знает, что это за канал:
   * она просто переводит нормализованное значение обратно в MIDI. Уверенность
   * 0 — честное «значения нет»: индикатор возвращается к прочерку, а не
   * показывает застывшую ноту.
   */
  const updateNote = (event: AxisEvent): void => {
    const scale = registry.axisScale(event.channel);
    if (scale === undefined || scale.kind !== 'midi') return;
    if (event.confidence <= 0) {
      note = null;
      return;
    }
    const midi = unitToMidi(event.value, scale.min, scale.max);
    if (!Number.isFinite(midi)) {
      note = null;
      return;
    }
    note = { midi, name: noteName(midi), cents: centsFromMidi(midi) };
  };

  const handleEvent = (event: InputEvent): void => {
    if (event.kind === 'axis') {
      channels.set(event.channel, event.value);
      // Диапазон канала нужен движку: без него ось считается уже приведённой
      // к 0…1, а у биполярного канала это сдвинуло бы ноль в край шкалы.
      //
      // Уверенность 0 — это «значения нет»: по такому событию параметры не
      // двигаются (иначе неуверенный ноль опрокинул бы их в край шкалы).
      if (event.confidence > 0) {
        const resolutions = engine.apply(event, registry.axisRange(event.channel));
        for (const resolution of resolutions) {
          port.applyParam(resolution.paramId, resolution.value);
          applied.set(resolution.paramId, resolution.value);
        }
      }
      updateNote(event);
      publishSoon();
      return;
    }

    if (event.kind === 'note') {
      // Закрытая нота — в журнал нот, а не в индикатор: индикатор показывает
      // текущую высоту, а здесь прозвучавшее целиком (длительность, вибрато).
      // Общий журнал сообщений для этого не годится: ноты закрываются на
      // каждом переходе и вытеснили бы оттуда сообщения об ошибках.
      notes.push({
        midi: event.midi,
        name: noteName(event.midi),
        cents: event.cents,
        startMs: event.startMs,
        durationMs: event.durationMs,
        vibratoCents: event.vibratoCents,
      });
      if (notes.length > NOTES_LIMIT) notes.splice(0, notes.length - NOTES_LIMIT);
      publishNow();
      return;
    }

    // Триггер в M1 ничего не делает: ритм — M2. Но он и не должен ронять
    // сессию: удар приходит по каждому кадру, и падение на нём остановило бы
    // весь инструмент.
  };

  const start = async (): Promise<void> => {
    // Повторный вход — пустой номер: два запуска подряд означали бы два
    // захвата микрофона, и один из них остался бы включённым навсегда.
    if (mode === 'starting' || mode === 'listening') return;

    // Режим меняется до первого await: пока идёт запуск, сессия «начинает
    // слушать», а не «слушает».
    mode = 'starting';
    publishNow();

    startEpoch += 1;
    const epoch = startEpoch;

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

    const run = async (): Promise<void> => {
      // Предыдущий запуск, если он ещё идёт, надо дождаться: два входа в
      // адаптер подряд — это снова два захвата микрофона, и закрыть их
      // можно только по одному.
      if (pendingStart !== null) await pendingStart;

      for (const adapter of registry.adapters) {
        if (epoch !== startEpoch) {
          appendLog('Запуск отменён: сессия выключена до конца старта');
          return;
        }
        try {
          await adapter.start(ctx);
        } catch (error) {
          // Отказ в разрешении или сбой захвата не должны ронять сессию:
          // инструмент остаётся включённым, а причина — в журнале.
          appendLog(`Источник «${adapter.title}»: не удалось запустить — ${errorText(error)}`);
        }
        if (epoch !== startEpoch) {
          // Пока шёл запуск, сессию остановили: дальше запускать нечего, и
          // «слушает» она больше не станет.
          appendLog('Запуск отменён: сессия выключена до конца старта');
          return;
        }
      }

      if (epoch !== startEpoch) return;
      mode = 'listening';
      publishNow();
    };

    const started = run();
    pendingStart = started;
    await started;
    if (pendingStart === started) pendingStart = null;
  };

  const stop = (): void => {
    // Старт, который ещё идёт, отменяется: когда он дойдёт до конца, сессия
    // не должна перейти в «слушает» — источника уже нет.
    startEpoch += 1;

    for (const adapter of registry.adapters) {
      try {
        adapter.stop();
      } catch (error) {
        appendLog(`Источник «${adapter.title}»: не удалось остановить — ${errorText(error)}`);
      }
    }
    mode = 'idle';
    // Ноты нет: источник выключен, а застывшая нота вводила бы в
    // заблуждение («инструмент помнит последнее, что играли»).
    note = null;
    publishNow();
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
    // Живой снимок, а не последний опубликованный: публикация склеивается в
    // кадр, и читать состояние «как есть» полезнее, чем ждать кадра.
    state: () => snapshot(),
    subscribe,
  };
};
