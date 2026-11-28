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

/**
 * Шкала канала: во что переводится нормализованное значение оси.
 *
 * Ось наружу всегда 0…1, но «0» в разных каналах — разное: в канале
 * высоты это нижняя нота шкалы, а в канале уровня — тишина. Шкалу
 * объявляет адаптер (он один знает, что означает его значение), а читает
 * её приложение: так сессия и индикатор остаются непричастными к
 * микрофону, а «низ шкалы» остаётся одним и тем же числом у всех.
 */
export type ChannelScale = {
  readonly kind: 'midi';
  /** Нижняя граница шкалы в MIDI. */
  readonly min: number;
  /** Верхняя граница шкалы в MIDI. */
  readonly max: number;
};

/** Описание одного канала адаптера. */
export type Capability = {
  /** Техническое имя канала: 'hand.height', 'mic.pitch', 'pad.axis0'. */
  readonly channel: string;
  /** Человеческое имя: 'Высота ладони'. */
  readonly label: string;
  readonly kind: CapabilityKind;
  /** Рабочий диапазон оси после калибровки. */
  readonly range?: { readonly min: number; readonly max: number };
  /**
   * Шкала канала, если значение оси значимо вне 0…1.
   *
   * Необязательна: у канала уровня смысла в шкале нет (там ноль — это
   * тишина), а у канала высоты она есть, и без неё индикатор не смог бы
   * показать ноту.
   */
  readonly scale?: ChannelScale;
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

/** Точка в пространстве кадра: доли кадра и глубина. */
export type Point3 = {
  readonly x: number;
  readonly y: number;
  readonly z: number;
};

/**
 * Событие точек: геометрия кадра (скелет руки, контуры).
 *
 * Отдельный вид события, а не ось: точек много, они не «значение», а
 * рисунок. Привязки их не крутят (движок привязок берёт только оси), но
 * интерфейс рисует — без этого камера работает вслепую.
 */
export type PointsEvent = {
  readonly kind: 'points';
  readonly source: SourceId;
  readonly channel: string;
  /** Мс аудио-часов сценария. */
  readonly tsMs: number;
  readonly points: readonly Point3[];
};

export type InputEvent = AxisEvent | TriggerEvent | NoteEvent | PointsEvent;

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
  /**
   * Запускать ли источник вместе с сессией.
   *
   * Камера запрашивает заметное разрешение и по умолчанию выключена
   * (docs/POSTANOVKA.md §10): её включает отдельная кнопка через
   * `session.startSource`. Не указано — источник стартует с сессией.
   */
  readonly autoStart?: boolean;

  /** Запросить разрешения и начать отдавать события. */
  start(ctx: AdapterContext): void | Promise<void>;
  stop(): void;
}
