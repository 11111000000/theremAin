/**
 * Контракт входной шины.
 *
 * Шина — единственная точка, где разные источники (микрофон, камера, датчики
 * устройства, касание, клавиатура, геймпад, MIDI) приводятся к общему виду.
 *
 * Ключевые решения:
 *  - Адаптер не знает, что он делает музыкой. Он знает только свои «каналы»:
 *    что он умеет измерять. Что каналом крутить — решают привязки
 *    (`domain/binding`), а не код адаптера.
 *  - Ось — непрерывная величина; триггер — момент с силой. Смешивать их
 *    нельзя: «удар» превратился бы в «громкость».
 *  - Время — сценарное (мс аудио-часов), а не `performance.now()` в момент
 *    обработки. Иначе квантование к сетке и оценка попадания поплывут.
 *  - Нормализация — забота адаптера: наружу уходит −1…1 или 0…1 вместе с
 *    `confidence`. Сырые градусы и пиксели — внутреннее дело адаптера.
 */

/** Идентификатор источника: 'mic', 'camera', 'motion', 'pointer', … */
export type SourceId = string;

/**
 * Что умеет канал: непрерывная ось или дискретное событие.
 *
 * `axis` — канал отдаёт значения, его можно привязать к параметру.
 * `trigger` — канал отдаёт события (удар, нота): у них своё действие, и в
 * ось они не превращаются.
 */
export type CapabilityKind = 'axis' | 'trigger';

/** Описание одного канала адаптера. */
export type Capability = {
  /** Техническое имя канала: 'hand.height', 'mic.pitch', 'pad.axis0'. */
  readonly channel: string;
  /** Человеческое имя: 'Высота ладони'. */
  readonly label: string;
  readonly kind: CapabilityKind;
  /** Рабочий диапазон оси после калибровки. */
  readonly range?: { readonly min: number; readonly max: number };
  readonly unit?: string;
};

/** Непрерывное значение канала. */
export type AxisEvent = {
  readonly kind: 'axis';
  readonly source: SourceId;
  readonly channel: string;
  /** Нормализованное значение: −1…1 или 0…1. */
  readonly value: number;
  /** Мс аудио-часов сценария. */
  readonly tsMs: number;
  /** 0…1: насколько адаптер уверен в значении (при потере трекинга → 0). */
  readonly confidence: number;
};

/**
 * Дискретное событие канала.
 *
 * Триггер — это момент с силой: «тут что-то ударили». У него нет ни начала,
 * ни конца, только метка времени и сила.
 */
export type TriggerEvent = {
  readonly kind: 'trigger';
  readonly source: SourceId;
  readonly channel: string;
  readonly tsMs: number;
  /** 0…1: сила удара, громкость щипка. */
  readonly strength: number;
  /** Необязательная метка: 'kick', 'hand.pinch', код клавиши. */
  readonly label?: string;
};

/**
 * Событие ноты: замеренная нота целиком.
 *
 * Отдельный вид события, а не триггер, потому что у ноты есть длительность:
 * триггер — это «тут ударили», нота — это «звучало от X до Y, вот такая
 * высота». Пока нота не доходит до шины, трекер высоты в домене работает
 * вхолостую, а оценка «попал/мимо» лишена опоры.
 */
export type NoteEvent = {
  readonly kind: 'note';
  readonly source: SourceId;
  readonly channel: string;
  /** Момент окончания ноты, мс аудио-часов сценария. */
  readonly tsMs: number;
  /** Высота в MIDI. */
  readonly midi: number;
  /** Отклонение от опорной частоты, центы. */
  readonly cents: number;
  readonly startMs: number;
  readonly durationMs: number;
  /**
   * Стандартное отклонение центов за ноту: 0 — ровный тон, >30 — вибрато.
   *
   * Меряется по сырой высоте детектора: по сглаженной вибрато выходило бы
   * вчетверо тише, и порог «>30» перестал бы работать.
   */
  readonly vibratoCents: number;
};

export type InputEvent = AxisEvent | TriggerEvent | NoteEvent;

/** Что адаптеру даёт приложение. */
export interface AdapterContext {
  /** Текущее время сцены в мс (AudioContext.currentTime * 1000). */
  readonly nowMs: () => number;
  readonly emit: (e: InputEvent) => void;
  /** Запросить разрешение пользователя; false — если отказали. */
  readonly requestPermission: () => Promise<boolean>;
  readonly log: (msg: string) => void;
}

/**
 * Источник входа. Единственное, что он умеет, — отдавать события и
 * объявлять свои каналы.
 *
 * События уходят ОДНИМ способом — через `ctx.emit`. Второго канала
 * (подписки на события адаптера) здесь намеренно нет: когда событие
 * отдавалось и в шину, и подписчикам, один и тот же удар доезжал до
 * приложения дважды, и привязка применяла его дважды.
 */
export interface InputAdapter {
  readonly id: SourceId;
  readonly title: string;
  readonly capabilities: readonly Capability[];

  /** Запросить разрешения и начать отдавать события. */
  start(ctx: AdapterContext): void | Promise<void>;
  stop(): void;
}
