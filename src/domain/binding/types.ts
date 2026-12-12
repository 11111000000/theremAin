/**
 * Привязки: единственное место, где решается, «что на что».
 *
 * Ни адаптер, ни параметр, ни режим не имеют права зашивать соответствие
 * между источником и звуком. Источник отдаёт ось — привязка превращает её в
 * значение параметра.
 *
 * Порядок применения трансформации:
 *   инверсия → кривая → deadzone → gain → clamp.
 */

import type { SourceId } from '~/domain/bus/types';
import type { ActionId, ParamId } from '~/domain/params/types';

export type Curve = 'linear' | 'exp' | 'log';

/** Как ось источника превращается в значение параметра. */
export type Transform = {
  readonly invert: boolean;
  readonly curve: Curve;
  /** 0…0.5 — зона молчания оси (шум, дрейф, шум камеры). */
  readonly deadzone: number;
  /** 0…4 — усиление после кривой. */
  readonly gain: number;
  /** Обрезать результат в диапазон параметра. */
  readonly clamp: boolean;
  /**
   * Собственное окно привязки в единицах параметра.
   *
   * Без него значение раскладывается на ВЕСЬ диапазон параметра. С ним —
   * на окно: терменвоксу нужно «две октавы по горизонтали руки», а не весь
   * диапазон детекции. Окно шире диапазона параметра обрезается им.
   */
  readonly span?: {
    readonly min: number;
    readonly max: number;
  };
};

/** Связь «канал источника → параметр». */
export type Binding = {
  readonly id: string;
  readonly source: SourceId;
  readonly channel: string;
  readonly target: ParamId;
  readonly transform: Transform;
  readonly enabled: boolean;
  /**
   * Приоритет при конфликте: несколько привязок на один параметр — побеждает
   * высший приоритет; при равенстве значения суммируются с клипом.
   */
  readonly priority: number;
};

/**
 * Связь «триггер источника → действие звука».
 *
 * Триггер нельзя привязать к параметру: удар — это не «громкость», а
 * событие (docs/INPUT-BUS.md §5, п. 4). Поэтому у триггерных привязок
 * отдельный тип и отдельная цель — действие. Правило то же: соответствие
 * «источник → действие» живёт здесь, а не в коде режима.
 */
export type ActionBinding = {
  readonly id: string;
  readonly source: SourceId;
  readonly channel: string;
  readonly action: ActionId;
  readonly enabled: boolean;
  /** Приоритет: несколько источников на одно действие — побеждает высший. */
  readonly priority: number;
};

/**
 * Значения по умолчанию: лёгкий deadzone от шума, линейная кривая, единичное
 * усиление. Deadzone 0.05 — около пяти процентов шкалы: этого хватает, чтобы
 * не «дрожал» микрофон, и не мешает осознанному движению.
 */
export const defaultTransform: Transform = {
  invert: false,
  curve: 'linear',
  deadzone: 0.05,
  gain: 1,
  clamp: true,
};
