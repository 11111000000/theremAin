/**
 * Банк параметров: полный список того, что приложение умеет менять на лету.
 *
 * «Любой звук — набор живых параметров»: голос, перкуссия, бас, луп и
 * эффекты описаны одними и теми же параметрами. Новый инструмент — это новая
 * группа параметров, а не новый вид управления.
 *
 * Значения по умолчанию — «нейтраль», к которой параметры плавно
 * возвращаются, когда источник замолчал или был отключён.
 */

export type ParamId = string;

export type ParamGroup = 'voice' | 'tone' | 'space' | 'time' | 'mix' | 'pattern';

/** Описание одного живого параметра. */
export type ParamSpec = {
  readonly id: ParamId;
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly default: number;
  readonly unit?: string;
  /**
   * Как параметр применяется к звуку: 0 — мгновенно, иначе время рампы в мс.
   * Рампа обязательна: резкая правка фильтра или частоты слышна как щелчок.
   */
  readonly rampMs: number;
  readonly group: ParamGroup;
};

/** Набор параметров: id → спецификация. */
export type ParamBank = ReadonlyMap<ParamId, ParamSpec>;
