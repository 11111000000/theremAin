/**
 * Сессия: режимы и оркестрация.
 *
 * Сессия — точка, где события шины превращаются в звук: ось → движок
 * привязок → параметр, триггер → привязка действия → удар. Она не знает,
 * что такое «высота» или «уровень» в частном смысле: она держит карту
 * каналов по именам, а что показывать — решает интерфейс.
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
import type { BindingResolution } from '~/domain/binding/engine';
import { routeActions } from '~/domain/binding/actions';
import { updateVoiceGate } from '~/domain/audio/envelope';
import type { VoiceGateState } from '~/domain/audio/envelope';
import { centsFromMidi, noteName, unitToMidi } from '~/domain/audio/noteMath';
import { snapMidiStable } from '~/domain/audio/scale';
import { fingerStopOffsetMidi, STOP_COUNT } from '~/domain/audio/fingerboard';
import type { ScaleSetting } from '~/domain/audio/scale';
import type { AdapterContext, AxisEvent, InputEvent, Point3, TriggerEvent } from '~/domain/bus/types';
import type { ActionBinding, Binding } from '~/domain/binding/types';
import { stepDurationMs } from '~/domain/grid/quantize';
import type { GridSpec } from '~/domain/grid/types';
import {
  closeLoop,
  cutHitsToCycle,
  emptyLoop,
  hitsInRange,
  isLoopOpen,
  reanchorPattern,
  recordHit,
} from '~/domain/pattern/loop';
import { emptyMelody, melodyNoteCount, melodyNotesInRange, recordMelodyNote } from '~/domain/melody/loop';
import type { MelodyLoop } from '~/domain/melody/types';
import type { LoopPattern } from '~/domain/pattern/types';
import type { ParamBank, ParamId, ParamSpec, SoundPort } from '~/domain/params/types';
import { buildTimingReport, gradeTap } from '~/domain/timing/grade';
import { estimateTempo } from '~/domain/timing/tempo';
import { detectStyle, styleById, styleGrid } from '~/domain/pattern/style';
import type { RhythmStyleId, StyleGuess } from '~/domain/pattern/style';
import type { TimingReport, TimingVerdict } from '~/domain/timing/types';
import type { Registry } from '~/application/registry';
import type { HarmonyDriver } from '~/application/harmony';
import type { BassDriver } from '~/application/bassDriver';
import { createStepScheduler } from '~/infrastructure/audio/scheduler';
import type { StepScheduler } from '~/infrastructure/audio/scheduler';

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

/** Вердикт последнего удара: для оверлея ритма. */
export type SessionHit = {
  readonly verdict: TimingVerdict;
  readonly deltaMs: number;
  /**
   * Тип удара, как его определил детектор: kick / snare / hat / click.
   *
   * Нужен для разбора: «хлопок не влияет на ритм» и «хлопок влияет, но
   * детектор зовёт его кик-ом» — это разные поломки, и по одному числу
   * их не различить.
   */
  readonly kind: string | null;
};

/** Ритм-состояние сессии: луп, последний удар и отчёт по точности. */
export type SessionRhythm = {
  /** Луп: сетка, длина и записанные удары. */
  readonly pattern: LoopPattern;
  /** Последний удар: как лёг относительно сетки. */
  readonly lastHit: SessionHit | null;
  /** Отчёт по всем ударам сессии. */
  readonly report: TimingReport;
  /**
   * Сколько нот записано в мелодию.
   *
   * Ноты поются голосом и лежат в своих местах ритм-петли: приложение
   * повторяет мелодию в том ритме, который человек задал хлопками.
   */
  readonly melodyNotes: number;
  /**
   * Темп сетки, BPM: луп играет в нём, и человек должен видеть это число —
   * иначе темп слышен только ушами и настраивается вслепую.
   */
  readonly tempoBpm: number;
  /**
   * Темп, услышанный по ударам, BPM; null — данных пока нет.
   *
   * Это то, что приложение САМО определило, а не заданный параметр:
   * человек стучит — приложение слушает и называет темп.
   */
  readonly detectedBpm: number | null;
  /** Уверенность в определённом темпе, 0…1. */
  readonly tempoConfidence: number;
  /** Догадка о стиле ритма: что приложение услышало в манере. */
  readonly styleGuess: StyleGuess | null;
  /** Выбранный стиль: по нему играет сетка. */
  readonly style: RhythmStyleId;
  /**
   * Идёт ли запись ударов в луп.
   *
   * Запись — отдельное действие человека, а не побочный эффект игры:
   * выключенная запись оставляет луп как есть, но новые удары в него не
   * попадают.
   */
  readonly recording: boolean;
  /**
   * Бегунок лупа: где сейчас цикл, мс от его начала.
   *
   * Число нужно интерфейсу, чтобы показать, где в записи мы находимся;
   * само по себе оно ничего не значит для звука.
   */
  readonly playheadMs: number;
};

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
  /** Какие источники сейчас запущены (id → запущен). */
  readonly sources: ReadonlyMap<string, boolean>;
  /** Ритм: луп и точность ударов. */
  readonly rhythm: SessionRhythm;
  /**
   * Последние точки по каналам геометрии (скелет руки и прочее).
   *
   * Нужны интерфейсу, чтобы нарисовать, что видит камера: без этого
   * источник работает, но человек не понимает, что именно он делает.
   */
  readonly points: ReadonlyMap<string, readonly Point3[]>;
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

/**
 * Фабрика планировщика лупа.
 *
 * Отдельный тип, а не конкретный класс: сессия знает только «кто-то
 * спрашивает окна по аудио-часам» — реализация (интервал, воркер, тест)
 * её не касается.
 */
export type LoopSchedulerFactory = (options: {
  readonly nowMs: () => number;
  readonly onWindow: (fromMs: number, toMs: number) => void;
}) => StepScheduler;

export type Session = {
  readonly start: () => Promise<void>;
  readonly stop: () => void;
  /**
   * Запустить один источник по кнопке (камера, FR-08).
   *
   * Источники с `autoStart: false` сессией не запускаются: им нужен
   * явный жест пользователя с объяснением, что будет видно.
   */
  readonly startSource: (sourceId: string) => Promise<void>;
  /** Остановить один источник; неизвестный id — пустой номер. */
  readonly stopSource: (sourceId: string) => void;
  readonly handleEvent: (event: InputEvent) => void;
  /**
   * Заменить привязки на лету (FR-14).
   *
   * Редактор привязок вызывает это при каждом изменении: источник
   * перезапускать не нужно, оси продолжают приходить, параметры продолжают
   * звучать — меняется только «что на что».
   */
  readonly setBindings: (bindings: readonly Binding[], actionBindings?: readonly ActionBinding[]) => void;
  /** Действующие привязки осей: режимам для восстановления своего набора. */
  readonly bindings: () => readonly Binding[];
  /** Действующие привязки действий. */
  readonly actionBindings: () => readonly ActionBinding[];
  /**
   * Переключить стиль ритма (docs/INPUT-BUS.md §7).
   *
   * Стиль меняет сетку: свинг, деление доли и множитель темпа. Луп
   * остаётся записанным, но играет уже по-новому — как смена размера.
   */
  readonly setStyle: (style: RhythmStyleId) => void;
  /**
   * Очистить луп: удары забыты, бас замолчал, отчёт обнулён.
   *
   * Нужно, потому что иначе луп живёт вечно и его нечем остановить, кроме
   * перезагрузки страницы.
   */
  readonly clearLoop: () => void;
  /** Включить или выключить запись ударов в луп. */
  readonly setRecording: (armed: boolean) => void;
  /**
   * Закончить запись с хвостом (второй клик лупера).
   *
   * Последняя нота закрывается ПОСЛЕ команды: запись гаснет не мгновенно,
   * а через короткий хвост, чтобы нота успела «дозреть», после чего цикл
   * замыкается и начинает повторяться.
   */
  readonly finishRecording: () => void;
  /**
   * Сдать высоту на октаву: +1 вверх, −1 вниз (кламп −2…+2).
   * Кнопки меню и жест глубины левой руки.
   */
  readonly shiftOctave: (delta: number) => void;
  /** Текущий перенос октав: для подписи в меню. */
  readonly octave: () => number;
  /**
   * Изменить длину закрытого цикла.
   *
   * @param ratio 0.5 — короче вдвое (ноты за новым концом выбрасываются),
   *              2 — длиннее вдвое (добавляется тишина)
   */
  readonly setCycleLength: (ratio: number) => void;
  /**
   * Записать сообщение в журнал сессии.
   *
   * Нужно интерфейсу: без него результат действия («петля скопирована»)
   * некуда показать — журнал нот для этого не годится.
   */
  readonly pushLog: (message: string) => void;
  /**
   * Замкнуть петлю сейчас: записанное становится повторяемым.
   *
   * Автоматика закрывает цикл паузой, но человек знает лучше: закончил
   * фразу — скажи об этом, и петля повторит ровно то, что он наиграл.
   */
  readonly closeLoopNow: () => void;
  /**
   * Петля как JSON: удобно перенести ритм в DAW или в другое приложение.
   *
   * Формат — простой и читаемый: моменты ударов и нот в мс аудио-часов,
   * границы цикла, сетка. Разбирается и человек, и программа.
   */
  readonly loopJson: () => string;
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
 * Хвост записи после отпускания кнопки, мс.
 *
 * Нота свиста закрывается ПОСЛЕ отпускания (детектор заметил тишину) —
 * гасить запись мгновенно значило терять последний звук фразы.
 */
const RECORDING_GRACE_MS = 400;

/**
 * Сколько смещений ударов помнить.
 *
 * Отчёт по точности живёт по последним ударам: ритм меняется, и удары
 * полугодовой давности только размывают «p90 ошибки».
 */
const HIT_DELTAS_LIMIT = 64;

/** Долей в такте: сетка 4/4 — умолчание, заявленное постановкой. */
const BEATS_PER_BAR = 4;

/** Шагов на долю: 1/16 — сетка FR-05. */
const SUBDIVISION = 4;

/** Сила удара штриха по струнам: заметная, но не форте. */
const STRUM_HIT_STRENGTH = 0.8;

/** Пауза не короче которой фраза не считается законченной, мс. */
const MIN_CLOSE_GAP_MS = 350;

/** Резерв закрытия при одном-единственном ударе, мс: сетке здесь нечего
 *  говорить — у человека один интервал, и он ещё не сыгран. */
const CLOSE_GAP_FALLBACK_MS = 900;

/** Хвост закрытого цикла, мс: немного тишины после последнего удара. */
const TAIL_CLOSE_MS = 120;

/** Резервный темп, BPM: для параметра, которого нет в банке. */

/**
 * Акустический запас, мс: сколько ещё идёт звук по воздуху до микрофона.
 *
 * Без него «свой звук» отмечался бы на пару миллисекунд раньше, чем его
 * услышат, и микрофон мог бы принять нашу игру за удар человека.
 */
const SELF_SOUND_AIR_MS = 12;

/**
 * Центроид нашего барабана, Гц: примерная характеристика для журнала.
 *
 * Сверка идёт по времени (звук широкополосный), но центроид остаётся в
 * подписи: по нему видно, ЧТО именно было отмечено.
 */
const SELF_SOUND_CENTROID_HZ = 600;
const FALLBACK_BPM = 120;

/** Резервный свинг: без параметра сетка ровная. */
const FALLBACK_SWING = 0;

/** Резервная длина лупа, тактов: для параметра, которого нет в банке. */
const FALLBACK_BARS = 2;

/**
 * Сколько последних ударов помнить для определения темпа и стиля.
 *
 * Восемь интервалов — то же окно, что у оценки темпа (§8.3): этого хватает,
 * чтобы услышать манеру, и мало, чтобы старые удачи правили новым темпом.
 */
const HIT_TIMES_LIMIT = 12;

/**
 * Уверенность, с которой определённый темп берётся за основу сетки.
 *
 * Ниже — темп считается шумом: сетка продолжает жить на заданном параметре,
 * потому что «уверенный» темп из двух ударов хуже заданного.
 */
const TEMPO_TRUST_CONFIDENCE = 0.5;

/**
 * Полный бенд, полутона: изгиб прижатого пальца до упора уводит ноту на
 * целый тон выше грифа — как бенд целой ноты на гитаре.
 */
const BEND_SPAN_SEMITONES = 2;

/** Границы ручного переноса октав: дальше уже не инструмент, а сирена. */
const OCTAVE_MIN = -2;
const OCTAVE_MAX = 2;

/**
 * Собрать параметр из вкладов каналов (INPUT-BUS §8).
 *
 * Суммирование — в ЕДИНИЦАХ ПАРАМЕТРА, а не в шкале 0…1: у привязки может
 * быть своё окно (span) высоты, и значение вклада уже отображено в него.
 * Пересборка из normalized через весь банк возвращала бы высоту окна
 * банка (52.5 вместо 60.5). Правило прежнее: побеждает высший приоритет;
 * при равенстве вклады складываются и клипятся диапазоном параметра.
 */
const combineContributions = (
  entries: readonly BindingResolution[],
  spec: ParamSpec,
): BindingResolution | null => {
  const first = entries[0];
  if (first === undefined) return null;
  let priority = Number.NEGATIVE_INFINITY;
  for (const entry of entries) {
    if (entry.priority > priority) priority = entry.priority;
  }
  const winners = entries.filter((entry) => entry.priority === priority);
  const winner = winners[0];
  if (winner === undefined) return null;
  let value = 0;
  for (const entry of winners) value += entry.value;
  return {
    paramId: first.paramId,
    normalized: winner.normalized,
    value: Math.min(Math.max(value, spec.min), spec.max),
    source: winner.source,
    channel: winner.channel,
    priority,
  };
};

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
  readonly createLoopScheduler?: LoopSchedulerFactory;
  /**
   * Драйвер гармонии: приложение подыгрывает устойчивому свисту.
   *
   * Сессия не решает, когда играть, — она только приносит драйверу ноту и
   * карту каналов: правила подыгрывания живут в application/harmony.
   */
  readonly harmony?: HarmonyDriver;
  /**
   * Драйвер баса: низ, который ведёт за голосом.
   *
   * Пулс лупа спрашивает у драйвера текущий корень — поэтому аккомпанемент
   * уезжает в тональность человека, а не играет в своей.
   */
  readonly bass?: BassDriver;
  /**
   * Живой лад («всегда в лад»): высота голоса прилипает к ступеням.
   *
   * Прилипание делается здесь, а не в адаптере: лад — свойство
   * ИНСТРУМЕНТА, а не источника. Свист, рука, MIDI-клавиатура — все
   * приводятся к одному строю, и переключение действует сразу, без
   * перезапуска источника.
   */
  readonly scale?: {
    readonly get: () => ScaleSetting;
  };
}): Session => {
  const { registry, port, params } = deps;
  const scheduler = deps.scheduler ?? defaultScheduler;
  const createLoopScheduler = deps.createLoopScheduler ?? createStepScheduler;
  let engine = createBindingEngine(registry.bindings, params);
  /** Действующие привязки осей: реестр — начальное значение. */
  let axisBindings: readonly Binding[] = registry.bindings;
  /** Действующие привязки осей: реестр — только начальное значение. */
  let actionBindings: readonly ActionBinding[] = registry.actionBindings;

  let mode: SessionMode = 'idle';
  /** Запущенные источники: включённые по кнопке — тоже здесь. */
  const startedSources = new Set<string>();
  const channels = new Map<string, number>();
  const applied = new Map<ParamId, number>();
  /**
   * Последний вклад каждого канала в каждый параметр.
   *
   * Привязки «сложить» (INPUT-BUS §8.2) живут здесь: сжатие кулака и
   * скорость правой руки вдвоём ведут громкость, дрожь обеих рук —
   * вибрато. Движок stateless и видит по одному событию, поэтому сумма
   * собирается в сессии: пришло событие — обновили вклад его канала и
   * пересобрали параметр из всех вкладов сразу.
   */
  const contributions = new Map<ParamId, Map<string, BindingResolution>>();
  const log: string[] = [];
  const notes: ClosedNote[] = [];
  let note: SessionNote | null = null;
  /**
   * Гейт голоса: артикуляция ноты.
   *
   * Сессия знает про него, потому что «голос» — единственный звук, который
   * обязан начинаться и заканчиваться: перкуссия уже имеет свою
   * огибающую, бас и гармония играют нотами. Без гейта голос — дрон.
   */
  let voiceGate: VoiceGateState = { open: false };
  /**
   * Ручной перенос октав: кнопки меню и жест глубины левой руки.
   * Применяется ПОСЛЕ лада и бенда — целыми октавами, лад не съедает.
   */
  let octave = 0;
  /**
   * Последняя прилипшая нота: память гистерезиса лада. Рука дрожит у
   * границы двух ступеней — нота не мигает (FR-12 для дискретного режима).
   */
  let lastSnappedMidi: number | null = null;
  /** Смещения последних ударов: из них собирается отчёт точности. */
  const hitDeltas: number[] = [];
  /**
   * Времена последних ударов, мс аудио-часов.
   *
   * По ним приложение определяет темп и стиль: это единственное место, где
   * живёт «что человек стучит» как таковое. Окно ограничено — старые удары
   * не должны определять сегодняшний темп.
   */
  const hitTimesMs: number[] = [];
  /** Выбранный стиль ритма: по нему строится сетка. */
  let style: RhythmStyleId = 'straight';
  let lastHit: SessionHit | null = null;
  let report: TimingReport = buildTimingReport(hitDeltas);
  /**
   * Запись в луп выключена при старте: лупер — явный режим на два клика
   * («вкл» → играл → «стоп»), руки игрока заняты инструментом, и
   * удерживать кнопку он не может (просьба игрока). Пока запись выключена,
   * удары и ноты звучат и размечают темп, но в луп не попадают.
   */
  let recording = false;
  /** Таймер хвоста записи: отпускание → пауза → закрыть цикл. */
  let finishHandle: ReturnType<typeof setTimeout> | null = null;
  /** Последние точки геометрии по каналам (скелет руки). */
  const points = new Map<string, readonly Point3[]>();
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

  /** Значение параметра: применённое, из банка или резерв. */
  const paramOr = (id: ParamId, fallback: number): number => {
    const appliedValue = applied.get(id);
    if (appliedValue !== undefined && Number.isFinite(appliedValue)) return appliedValue;
    return params.get(id)?.default ?? fallback;
  };

  /**
   * Сетка лупа из текущих параметров.
   *
   * Темп, свинг и длина — живые параметры: когда их начнут привязывать
   * (редактор привязок, M3), луп подхватит новые значения на следующем
   * ударе. Сетка 4/4 и шаг 1/16 — константы FR-05, а не параметры.
   */
  function currentGrid(): GridSpec {
    const base: GridSpec = {
      // Темп — услышанный, если удары звучат ровно; иначе заданный.
      bpm: trustedBpm() ?? paramOr('time.tempo', FALLBACK_BPM),
      beatsPerBar: BEATS_PER_BAR,
      subdivision: SUBDIVISION,
      swing: paramOr('time.swing', FALLBACK_SWING),
      offsetMs: 0,
    };
    return styleGrid(styleById(style), base);
  }

  /**
   * Темп, которому можно верить.
   *
   * Определённый по ударам темп берётся за основу сетки, только если
   * уверенность достаточна: два удара подряд — это ещё не темп, а вот
   * ровная серия — уже темп, и приложение обязано его подхватить.
   */
  function trustedBpm(): number | null {
    const estimate = estimateTempo(hitTimesMs);
    if (estimate.bpm === null) return null;
    if (estimate.confidence < TEMPO_TRUST_CONFIDENCE) return null;
    if (estimate.bpm < 40 || estimate.bpm > 200) return null;
    return estimate.bpm;
  }

  /** Что приложение услышало: темп, уверенность и догадка о стиле. */
  function heardRhythm(): { bpm: number | null; confidence: number; guess: StyleGuess | null } {
    const estimate = estimateTempo(hitTimesMs);
    return {
      bpm: estimate.bpm,
      confidence: estimate.confidence,
      guess: detectStyle(estimate.intervalsMs),
    };
  }

  /** Длина лупа в тактах: из параметра `pattern.length`. */
  function loopBars(): number {
    return Math.trunc(paramOr('pattern.length', FALLBACK_BARS));
  }

  /** Луп сессии: пустой, на текущие темп и длину. */
  let pattern: LoopPattern = emptyLoop(loopBars(), currentGrid());
  /** Мелодия: ноты, наигранные голосом поверх ритма. */
  let melody: MelodyLoop = emptyMelody();
  /**
   * Сетка, под которую записан текущий луп.
   *
   * Нужна для пересчёта: пока человек хлопает, темп уточняется, и удары,
   * записанные по старой сетке, переезжают в новую (см. reanchorPattern).
   */
  let patternGrid: GridSpec = currentGrid();

  /**
   * Где сейчас бегунок лупа, мс от начала цикла.
   *
   * Цикл бесконечен, поэтому позиция — остаток от деления на период лупа.
   * Пустой луп (шагов нет) даёт 0: бегунку нечего показывать.
   */
  const playheadMs = (): number => {
    // Пока цикл открыт, бегунку нечего показывать: запись ещё растёт.
    if (pattern.cycleMs <= 0) return 0;
    const now = port.nowMs();
    if (!Number.isFinite(now)) return 0;
    return ((now - pattern.cycleStartMs) % pattern.cycleMs + pattern.cycleMs) % pattern.cycleMs;
  };

  const snapshot = (): SessionState => ({
    mode,
    channels: new Map(channels),
    note,
    notes: [...notes],
    log: [...log],
    params: new Map(applied),
    sources: new Map(
      registry.adapters.map((adapter) => [adapter.id, startedSources.has(adapter.id)]),
    ),
    rhythm: {
      pattern,
      lastHit,
      report,
      melodyNotes: melodyNoteCount(melody),
      tempoBpm: currentGrid().bpm,
      detectedBpm: heardRhythm().bpm,
      tempoConfidence: heardRhythm().confidence,
      styleGuess: heardRhythm().guess,
      style,
      recording,
      playheadMs: playheadMs(),
    },
    points: new Map(points),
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
   * Обновить индикатор ноты.
   *
   * Приоритет — ПРИМЕНЁННОЙ высоте голоса: индикатор показывает то, что
   * звучит (с прилипанием к ладу), а не сырую ось источника. Ось со шкалой
   * MIDI — запасной путь для источников, которые не идут через голос.
   * Уверенность 0 — честное «значения нет»: прочерк, а не застывшая нота.
   */
  const updateNote = (event: AxisEvent, appliedPitch: number | undefined): void => {
    if (appliedPitch !== undefined && Number.isFinite(appliedPitch)) {
      note = {
        midi: appliedPitch,
        name: noteName(appliedPitch),
        cents: centsFromMidi(appliedPitch),
      };
      return;
    }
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

  /**
   * Заполнить окно планировщика ударами лупа.
   *
   * Планировщик спрашивает окно по аудио-часам; сессия знает паттерн и
   * отдаёт каждый шаг в его время. Пока сессия не слушает, окно пусто:
   * луп без источника — это воспроизведение, а сессия — инструмент, а не
   * плеер.
   */
  const scheduleLoopWindow = (fromMs: number, toMs: number): void => {
    if (mode !== 'listening') return;

    // Фраза кончилась — человек замолчал. Цикл замыкается на записанном
    // отрезке, и дальше приложение повторяет ИХ ритм, а не ровную сетку.
    if (recording && isLoopOpen(pattern) && pattern.hits.length > 0) {
      const last = pattern.hits[pattern.hits.length - 1];
      const now = port.nowMs();
      if (last !== undefined && Number.isFinite(now) && now - last.atMs > closeGapMs()) {
        pattern = closeLoop(pattern, tailMs());
        publishNow();
      }
    }

    for (const hit of hitsInRange(pattern, fromMs, toMs)) {
      port.trigger('percussion.hit', hit.strength, hit.timeMs);
      // Луп тоже слышен микрофоном: каждая запланированная нота
      // отмечается заранее, с учётом задержки вывода.
      announceSelfSound(hit.timeMs);
    }
    // Мелодия: ноты, наигранные голосом, повторяются в ритме петли —
    // каждая на своём месте в цикле.
    if (pattern.cycleMs > 0) {
      for (const note of melodyNotesInRange(
        melody,
        pattern.cycleStartMs,
        pattern.cycleMs,
        fromMs,
        toMs,
      )) {
        // Аккорд звучит всеми высотами одновременно: штрих — это жест, а
        // не последовательность нот.
        const pitches = note.midis ?? [note.midi];
        for (const midi of pitches) {
          port.playNote(midi, note.durationMs, note.timeMs);
        }
      }
    }

    // Пульс баса и гармония-аккомпанемент в воспроизведении ВЫКЛЮЧЕНЫ:
    // человек просил чистый голос виолончели, а ровный низ звучал
    // «метрономом с шуршанием». Низ держит ДРОН бас-драйвера — он тянется,
    // пока поёшь, и не отстукивает доли. Линия пульса и вывод аккордов
    // остались в домене (bassNotesInCycle, chordRootsForCycle) — библиотека
    // на случай, когда сопровождение снова понадобится.
  };

  /**
   * Пауза, после которой фраза считается законченной, мс.
   *
   * Порог — полтора интервала между последними ударами: пауза длиннее
   * половины фразы означает, что человек закончил и ждёт. Нижняя граница
   * (350 мс) спасает от того, чтобы тишина между двумя ударами в одном
   * такте закрыла цикл.
   *
   * Один удар — интервалов нет: резерв фиксированный, а не от сетки.
   */
  const closeGapMs = (): number => {
    const hits = pattern.hits;
    const last = hits[hits.length - 1];
    const previous = hits[hits.length - 2];
    const interval = last !== undefined && previous !== undefined ? last.atMs - previous.atMs : 0;
    const gap = interval > 0 ? interval * 1.5 : CLOSE_GAP_FALLBACK_MS;
    return Math.max(gap, MIN_CLOSE_GAP_MS);
  };

  /**
   * Хвост цикла, мс: немного тишины после последнего удара, чтобы он не
   * оказался ровно на границе и не прозвучал дважды — в конце повтора и в
   * начале следующего. Фиксированный: свободный темп не должен зависеть
   * от шага сетки.
   */
  const tailMs = (): number => TAIL_CLOSE_MS;

  const loopScheduler = createLoopScheduler({
    nowMs: () => port.nowMs(),
    onWindow: scheduleLoopWindow,
  });
  /** Запущен ли планировщик лупа. */
  let loopRunning = false;

  /**
   * Запустить планировщик лупа с первым ударом.
   *
   * Пустому лупу незачем тикать: пока человек не стучал, окна всегда
   * пусты. Запуск по первому удару, а не по старту сессии, оставляет
   * «просто поговорить в микрофон» без лишнего таймера.
   */
  const ensureLoopRunning = (): void => {
    if (loopRunning) return;
    loopRunning = true;
    loopScheduler.start();
  };

  /** Остановить планировщик лупа. */
  const stopLoop = (): void => {
    if (!loopRunning) return;
    loopRunning = false;
    loopScheduler.stop();
  };

  /**
   * Триггер: привязка действия решает, что сделать.
   *
   * Живой удар звучит сразу («фан-дубль», docs/POSTANOVKA.md §8.3): связь
   * «я постучал — и вот это прозвучало» важнее идеальной сетки. В луп удар
   * ложится в свой шаг и с этого момента повторяется.
   */
  /**
   * Сказать источникам: «этот звук воспроизвело приложение».
   *
   * Микрофон слышит колонки: без этой отметки приложение примет собственную
   * игру за удар человека, запишет её в луп и начнёт играть сам с собой
   * (docs/POSTANOVKA.md §9.2).
   *
   * Перевод времени: у воспроизведения и у микрофона РАЗНЫЕ часы (у
   * микрофона свой аудио-контекст со своей нулевой точкой), поэтому момент
   * звука переводится из часов приложения в часы источника.
   */
  const announceSelfSound = (playTimeMs: number): void => {
    const latencyMs = port.outputLatencyMs?.() ?? 0;
    for (const adapter of registry.adapters) {
      if (adapter.markSelfSound === undefined || adapter.clockNowMs === undefined) continue;
      // Разница часов: часы приложения минус часы источника.
      const offsetMs = port.nowMs() - adapter.clockNowMs();
      adapter.markSelfSound({
        atMs: playTimeMs + latencyMs + SELF_SOUND_AIR_MS - offsetMs,
        centroidHz: SELF_SOUND_CENTROID_HZ,
        broadband: true,
      });
    }
  };

  const handleTrigger = (event: TriggerEvent): void => {
    const actions = routeActions(actionBindings, event);
    if (actions.length === 0) return;

    for (const action of actions) {
      if (action !== 'percussion.hit') continue;

      const playTimeMs = port.nowMs();
      port.trigger(action, event.strength, playTimeMs);
      // Отметка своего звука: «фан-дубль» услышат микрофоном, и без
      // отметки он стал бы вторым ударом в ритме.
      announceSelfSound(playTimeMs);

      // Время удара нужно для определения темпа и стиля даже тогда, когда
      // запись в луп выключена: человек стучит — приложение слушает.
      hitTimesMs.push(event.tsMs);
      if (hitTimesMs.length > HIT_TIMES_LIMIT) {
        hitTimesMs.splice(0, hitTimesMs.length - HIT_TIMES_LIMIT);
      }

      if (!recording) {
        // Запись выключена: удар звучит, но в луп не попадает.
        continue;
      }
      const grid = currentGrid();
      if (grid.bpm !== patternGrid.bpm) {
        // Темп уточнился — сетка едет, моменты ударов остаются как есть.
        pattern = reanchorPattern({ ...pattern, grid }, patternGrid);
        patternGrid = grid;
      }
      const recorded = recordHit(pattern, event.tsMs, event.strength);
      if (recorded === null) continue;
      pattern = recorded.pattern;
      ensureLoopRunning();
      lastHit = {
        verdict: gradeTap(recorded.deltaMs).verdict,
        deltaMs: recorded.deltaMs,
        kind: event.label ?? null,
      };
      hitDeltas.push(recorded.deltaMs);
      if (hitDeltas.length > HIT_DELTAS_LIMIT) {
        hitDeltas.splice(0, hitDeltas.length - HIT_DELTAS_LIMIT);
      }
      report = buildTimingReport(hitDeltas);
    }

    publishNow();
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
        let appliedPitch: number | undefined;
        const touched = new Set<ParamId>();
        for (const resolution of resolutions) {
          let perChannel = contributions.get(resolution.paramId);
          if (perChannel === undefined) {
            perChannel = new Map();
            contributions.set(resolution.paramId, perChannel);
          }
          perChannel.set(resolution.channel, resolution);
          touched.add(resolution.paramId);
        }
        // Поправки высоты (гриф, бенд) не привязаны к параметру напрямую:
        // их событие само ничего не разрешает, но нота должна
        // пересчитаться в ТОМ ЖЕ кадре, а не через кадр.
        if ((event.channel === 'right.stop' || event.channel === 'right.bend')
          && contributions.has('voice.pitch')) {
          touched.add('voice.pitch');
        }
        // Пересобрать из ВСЕХ вкладов сразу: у «сложить» вклады одного
        // кадра идут вместе (сжатие + скорость), у конфликта побеждает
        // высший приоритет (INPUT-BUS §8.1).
        for (const paramId of touched) {
          const spec = params.get(paramId);
          if (spec === undefined) continue;
          const entries = [...(contributions.get(paramId)?.values() ?? [])];
          const combined = combineContributions(entries, spec);
          if (combined === null) continue;
          if (combined.paramId === 'voice.level') {
            // Гейт обновляется ДО решения о значении: громкое событие
            // открывает ноту и звучит сразу, а не со следующего кадра.
            voiceGate = updateVoiceGate(combined.value, voiceGate);
          }
          // Уровень голоса проходит гейт: закрыт — нота молчит (в ноль),
          // открыт — звучит. Рампы атаки/релиза — в движке.
          let value = combined.paramId === 'voice.level' && !voiceGate.open
            ? 0
            : combined.value;
          if (combined.paramId === 'voice.pitch' && deps.scale !== undefined) {
            // Гриф виолончели: прижатый палец левой руки сдвигает ноту на
            // ступени лада ОТ базовой высоты (левая ближе/дальше). Здесь, а
            // не в привязке: у сдвига нет своего параметра, это поправка к
            // высоте. Опоздание на кадр допустимо: позиция пальца дискретна
            // и меняется редко.
            if (combined.channel === 'right.height') {
              const stopNorm = channels.get('right.stop');
              if (stopNorm !== undefined && stopNorm > 0) {
                value += fingerStopOffsetMidi(
                  deps.scale.get(),
                  value,
                  Math.round(stopNorm * (STOP_COUNT - 1)),
                );
              }
            }
            // Прилипание к ладу — здесь: см. deps.scale выше. Гистерезис
            // держит ноту, пока рука дрожит у границы ступеней: тонкое
            // движение звучит ЧЁТКО, а не мигает туда-сюда.
            value = snapMidiStable(value, deps.scale.get(), lastSnappedMidi);
            // Бенд — ПОСЛЕ прилипания: изгиб прижатого пальца плавно
            // уводит ноту от грифа, и это микротон, который лад не имеет
            // права съедать. Вибрато поверх даст «двойное бенд» — так и
            // задумано (просьба игрока).
            const bendNorm = channels.get('right.bend');
            if (bendNorm !== undefined && bendNorm > 0) {
              value += bendNorm * BEND_SPAN_SEMITONES;
            }
            // Перенос октавы — целыми октавами поверх всего: и лад, и
            // бенд сохраняются, меняется только «этаж».
            value += octave * 12;
            lastSnappedMidi = value;
          }
          port.applyParam(paramId, value);
          applied.set(paramId, value);
          if (paramId === 'voice.pitch') appliedPitch = value;
        }
        updateNote(event, appliedPitch);
      }
      if (event.confidence <= 0) {
        // Канал, ведущий высоту, потерял значение (рука ушла из кадра):
        // индикатор уходит в прочерк, а не показывает застывшую ноту.
        const drivesPitch = axisBindings.some(
          (binding) =>
            binding.enabled
            && binding.channel === event.channel
            && binding.target === 'voice.pitch',
        );
        if (drivesPitch) {
          note = null;
          // Память прилипания тоже чистится: рука вернулась — прилипаем
          // заново, без «залипания» на ноте двухсекундной давности.
          lastSnappedMidi = null;
        }
        updateNote(event, undefined);
      }
      // Подыгрывание: драйверы смотрят на ПРИМЕНЁННЫЕ параметры, а не на
      // сырые оси: закон громкости (что ведёт voice.level) может менять
      // любая привязка, а «слышно ли человека» для них — одно и то же.
      deps.harmony?.update(note, applied, port.nowMs());
      deps.bass?.update(note, applied, port.nowMs());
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
      // Пока идёт запись, ноты кладутся в мелодию: потом они зазвучат в
      // ритме петли, на тех же местах, где человек их пел.
      if (recording) {
        const recorded = recordMelodyNote(melody, event.startMs, event.midi, event.durationMs);
        melody = recorded.melody;
        if (recorded.mergedIntoChord) {
          // Штрих — это ещё и удар ритма: гитарная фраза задаёт петлю так
          // же, как хлопки, только вместе с аккордом.
          //
          // Удар ставится в МОМЕНТ АККОРДА (первая струна штриха), а не в
          // момент текущей ноты: каскад струн — один жест.
          const chordAtMs = melody.notes.find(
            (note) => note.midis !== undefined && note.midis.includes(event.midi),
          )?.atMs ?? event.startMs;
          const strumHit = recordHit(pattern, chordAtMs, STRUM_HIT_STRENGTH);
          if (strumHit !== null) {
            pattern = strumHit.pattern;
            ensureLoopRunning();
          }
        }
      }
      if (notes.length > NOTES_LIMIT) notes.splice(0, notes.length - NOTES_LIMIT);
      publishNow();
      return;
    }

    if (event.kind === 'points') {
      // Геометрия — для интерфейса: скелет руки на экране. Привязки её не
      // крутят, поэтому состояние параметров не меняется.
      points.set(event.channel, event.points);
      publishSoon();
      return;
    }

    if (event.kind === 'trigger') {
      handleTrigger(event);
      return;
    }
  };

  const closeLoopNow = (): void => {
    if (pattern.hits.length === 0) return;
    if (!isLoopOpen(pattern)) return;
    pattern = closeLoop(pattern, tailMs());
    publishNow();
  };

  const loopJson = (): string => JSON.stringify({
    cycleStartMs: pattern.cycleStartMs,
    cycleMs: pattern.cycleMs,
    grid: pattern.grid,
    hits: pattern.hits.map((hit) => ({ atMs: hit.atMs, strength: hit.strength })),
    melody: melody.notes.map((note) => ({
      atMs: note.atMs,
      midi: note.midi,
      durationMs: note.durationMs,
      ...(note.midis === undefined ? {} : { midis: note.midis }),
    })),
  }, null, 2);

  const clearLoop = (): void => {
    if (finishHandle !== null) {
      clearTimeout(finishHandle);
      finishHandle = null;
    }
    pattern = emptyLoop(loopBars(), currentGrid());
    melody = emptyMelody();
    lastHit = null;
    hitDeltas.length = 0;
    report = buildTimingReport(hitDeltas);
    publishNow();
  };

  const setRecording = (armed: boolean): void => {
    // Повторное нажатие во время хвоста отменяет закрытие: человек начал
    // новую попытку, а не закончил старую.
    if (armed && finishHandle !== null) {
      clearTimeout(finishHandle);
      finishHandle = null;
    }
    recording = armed;
    publishNow();
  };

  const finishRecording = (): void => {
    if (!recording || finishHandle !== null) return;
    finishHandle = setTimeout(() => {
      finishHandle = null;
      if (!recording) return;
      recording = false;
      closeLoopNow();
      publishNow();
    }, RECORDING_GRACE_MS);
  };

  const shiftOctave = (delta: number): void => {
    const next = Math.min(OCTAVE_MAX, Math.max(OCTAVE_MIN, octave + delta));
    if (next === octave) return;
    octave = next;
    appendLog(`Октава: ${octave > 0 ? `+${octave}` : octave}`);
    publishNow();
  };

  const setCycleLength = (ratio: number): void => {
    if (pattern.cycleMs <= 0) return;
    const nextMs = Math.round(pattern.cycleMs * ratio);
    // Минимальный цикл: два шага сетки — короче уже не ритм, а треск.
    const minMs = Math.max(500, stepDurationMs(currentGrid()) * 2);
    if (!Number.isFinite(nextMs) || nextMs < minMs) return;

    // Мелодия режется той же фазой, что и удары: ноты и удары — одна
    // музыка, и половина лупа без половины мелодии врала бы.
    const keptMelody = melody.notes.filter((note) => {
      const phase = ((note.atMs - pattern.cycleStartMs) % pattern.cycleMs + pattern.cycleMs) % pattern.cycleMs;
      return phase < nextMs;
    });
    pattern = cutHitsToCycle(pattern, nextMs);
    melody = { notes: keptMelody };
    publishNow();
  };

  const setStyle = (next: RhythmStyleId): void => {
    if (style === next) return;
    style = next;
    // Луп остаётся записанным, но сетка меняется: та же запись в новом
    // размере — как смена размера ударной установки.
    pattern = { ...pattern, grid: currentGrid() };
    publishNow();
  };

  const setBindings = (bindings: readonly Binding[], nextActionBindings?: readonly ActionBinding[]): void => {
    engine = createBindingEngine(bindings, params);
    // Вклады от старых привязок не должны досуммироваться в новые: после
    // смены набора параметр собирается заново, с чистого листа.
    contributions.clear();
    axisBindings = bindings;
    if (nextActionBindings !== undefined) actionBindings = nextActionBindings;
    publishNow();
  };

  const getBindings = (): readonly Binding[] => axisBindings;
  const getActionBindings = (): readonly ActionBinding[] => actionBindings;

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

    const ctx = adapterContext();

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
        // Камера и другие «по кнопке» — не здесь: сессия стартует только
        // источники, которые играют сразу (docs/POSTANOVKA.md §10).
        if (adapter.autoStart === false) continue;
        if (startedSources.has(adapter.id)) continue;
        try {
          await adapter.start(ctx);
        } catch (error) {
          // Отказ в разрешении или сбой захвата не должны ронять сессию:
          // инструмент остаётся включённым, а причина — в журнале.
          appendLog(`Источник «${adapter.title}»: не удалось запустить — ${errorText(error)}`);
        }
        if (epoch !== startEpoch) {
          // Пока шёл запуск, сессию остановили: stop() уже закрыл все
          // источники (в том числе этот, если он успел запуститься), и в
          // учёт запущенных записывать его нельзя.
          appendLog('Запуск отменён: сессия выключена до конца старта');
          return;
        }
        startedSources.add(adapter.id);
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

  /**
   * Контекст адаптеров один на сессию: события и время общие. Запрос
   * разрешения здесь — микрофонный, потому что микрофон — единственный
   * автостартовый источник, которому оно нужно.
   */
  const adapterContext = (): AdapterContext => ({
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
  });

  const startSource = async (sourceId: string): Promise<void> => {
    const adapter = registry.adapters.find((candidate) => candidate.id === sourceId);
    if (adapter === undefined) return;
    if (startedSources.has(sourceId)) return;

    // Бронь ставится ДО первого await: двойной клик по кнопке — два входа
    // в адаптер (два getUserMedia), и второй затирал бы первый.
    startedSources.add(sourceId);
    publishNow();
    try {
      await adapter.start(adapterContext());
    } catch (error) {
      // Не запустился — бронь снимается: кнопку можно нажать снова.
      startedSources.delete(sourceId);
      appendLog(`Источник «${adapter.title}»: не удалось запустить — ${errorText(error)}`);
    }
    publishNow();
  };

  const stopSource = (sourceId: string): void => {
    const adapter = registry.adapters.find((candidate) => candidate.id === sourceId);
    if (adapter === undefined || !startedSources.has(sourceId)) return;
    try {
      adapter.stop();
    } catch (error) {
      appendLog(`Источник «${adapter.title}»: не удалось остановить — ${errorText(error)}`);
    }
    startedSources.delete(sourceId);
    publishNow();
  };

  const stop = (): void => {
    // Старт, который ещё идёт, отменяется: когда он дойдёт до конца, сессия
    // не должна перейти в «слушает» — источника уже нет.
    startEpoch += 1;

    // Хвост записи при остановке сессии не нужен: закрываем таймер, чтобы
    // он не «дозаписывал» в выключенный инструмент.
    if (finishHandle !== null) {
      clearTimeout(finishHandle);
      finishHandle = null;
    }

    // Планировщик останавливается первым: его окна наполняют будущее звуком,
    // и держать их после остановки — значит доигрывать луп без источника.
    stopLoop();

    for (const adapter of registry.adapters) {
      try {
        if (startedSources.has(adapter.id) || adapter.autoStart !== false) {
          adapter.stop();
        }
      } catch (error) {
        appendLog(`Источник «${adapter.title}»: не удалось остановить — ${errorText(error)}`);
      }
    }
    startedSources.clear();
    // Голоса больше нет — гармония и бас отпускают ноты, иначе они висели
    // бы после выключения микрофона.
    deps.harmony?.release();
    deps.bass?.release();

    // Нейтраль (FR-12, FR-18): источник выключен — параметры плавно
    // возвращаются к значениям банка. Рампы порта делают возврат плавным,
    // а не скачком в ноль; без этого инструмент «замирал» на последней
    // ноте до следующего включения.
    for (const spec of params.values()) {
      port.applyParam(spec.id, spec.default);
      applied.set(spec.id, spec.default);
    }
    contributions.clear();
    mode = 'idle';
    // Октава — ручной этаж: выключение возвращает обычный.
    octave = 0;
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
    startSource,
    stopSource,
    clearLoop,
    shiftOctave,
    octave: () => octave,
    setRecording,
    finishRecording,
    setCycleLength,
    pushLog: appendLog,
    closeLoopNow,
    loopJson,
    handleEvent,
    setBindings,
    bindings: getBindings,
    actionBindings: getActionBindings,
    setStyle,
    // Живой снимок, а не последний опубликованный: публикация склеивается в
    // кадр, и читать состояние «как есть» полезнее, чем ждать кадра.
    state: () => snapshot(),
    subscribe,
  };
};
