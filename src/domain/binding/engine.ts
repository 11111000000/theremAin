/**
 * Движок привязок: единственное место, где ось источника становится
 * значением параметра.
 *
 * Ядро не знает, что такое микрофон или камера: движок получает событие
 * шины и список привязок, а решает только «какая привязка на какой
 * параметр сработала». Всё остальное — рампы, возврат к нейтрали,
 * anti-feedback — забота слоя application, потому что там известно, что
 * и как звучит.
 *
 * **Движок stateless.** Он не помнит, что приходило раньше, поэтому
 * разрешить конфликт между двумя разными источниками «внутри себя» не
 * может: каждый источник приходит своим событием. Такой конфликт —
 * «свист» и «ладонь» тянут `voice.pitch` в разные стороны
 * (docs/INPUT-BUS.md §8, п. 2) — разрешает приложение: оно держит
 * последний вклад каждого источника и зовёт `resolveConflict`.
 *
 * Конфликт внутри одного события (несколько привязок одного канала на один
 * параметр) движок разрешает сам — по тем же правилам, что и
 * `resolveConflict`: правило конфликта живёт в одном месте и не расходится
 * между путями.
 */

import type { Binding } from '~/domain/binding/types';
import type { AxisRange } from '~/domain/binding/transform';
import { applyTransform, normalizeAxis } from '~/domain/binding/transform';
import type { InputEvent, SourceId } from '~/domain/bus/types';
import type { ParamBank, ParamId, ParamSpec } from '~/domain/params/types';

/** Ноль шкалы — значение битого диапазона вместо NaN. */
const ZERO = 0;

/** Что привело к значению параметра. */
export type BindingResolution = {
  /** Какой параметр пришёл в движение. */
  readonly paramId: ParamId;
  /**
   * Значение в шкале 0…1 до отображения в диапазон параметра. Вне 0…1 —
   * если трансформация привязки отключила clamp («перелёт»).
   */
  readonly normalized: number;
  /** Значение параметра — всегда внутри его диапазона [min, max]. */
  readonly value: number;
  /** Источник, чья привязка определила результат. */
  readonly source: SourceId;
  /** Канал источника. */
  readonly channel: string;
  /** Приоритет победившей привязки (при «сложить» — общий для группы). */
  readonly priority: number;
};

/** Движок: событие шины → значения параметров. */
export type BindingEngine = {
  /**
   * @param event     событие шины
   * @param axisRange рабочий диапазон канала источника (из реестра
   *                 адаптеров): нужен, чтобы привести ось к 0…1. Диапазон
   *                 принадлежит каналу, а не привязке, поэтому приходит
   *                 аргументом. Без него ось считается уже приведённой.
   */
  readonly apply: (
    event: InputEvent,
    axisRange?: AxisRange,
  ) => readonly BindingResolution[];
};

/** Пустой результат: ни одна привязка не сработала. */
const EMPTY_RESULT: readonly BindingResolution[] = Object.freeze([]);

/**
 * Правило конфликта в одном месте: побеждает высший приоритет; при
 * равенстве вклады складываются в шкале 0…1.
 *
 * Сумма считается в шкале 0…1, а не в единицах параметра: иначе на шкале с
 * ненулевым низом (например, высота 36…96) два источника на половинной
 * позиции складывались бы в потолок, и «сложить» значило бы «перебор».
 *
 * Поэтому сумма нескольких вкладов обрезается единицей: шкала одна, и
 * «занято 1.4 шкалы» — бессмыслица. Единственный вклад НЕ обрезается: его
 * значение может выйти за 0…1 намеренно («перелёт» — трансформация привязки
 * с отключённым clamp), и этот выход должен быть виден.
 */
const resolveGroup = <
  T extends { readonly priority: number; readonly normalized: number },
>(
  items: readonly T[],
): {
  readonly priority: number;
  readonly normalized: number;
  readonly winners: readonly T[];
} => {
  let priority = Number.NEGATIVE_INFINITY;
  for (const item of items) {
    if (item.priority > priority) priority = item.priority;
  }
  const winners = items.filter((item) => item.priority === priority);
  let normalized = 0;
  for (const winner of winners) normalized += winner.normalized;
  if (winners.length > 1 && normalized > 1) normalized = 1;
  return { priority, normalized, winners };
};

/** Отображение значения в шкале 0…1 в диапазон параметра с обрезкой. */
const valueFor = (normalized: number, spec: ParamSpec): number => {
  const min = spec.min;
  const max = spec.max;
  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    // Битый диапазон в банке — ноль вместо NaN.
    return ZERO;
  }
  const span = max - min;
  const raw = span > 0 ? min + normalized * span : min;
  return Math.min(Math.max(raw, min), max);
};

/** Окно привязки: раскладка шкалы 0…1 в окно параметра с обрезкой. */
const valueForSpan = (
  normalized: number,
  span: { readonly min: number; readonly max: number },
  spec: ParamSpec,
): number => {
  if (!Number.isFinite(span.min) || !Number.isFinite(span.max) || span.max <= span.min) {
    // Битое окно — не выдумывать значение.
    return ZERO;
  }
  // Окно живёт внутри диапазона параметра: банк — язык инструмента.
  const min = Math.max(span.min, spec.min);
  const max = Math.min(span.max, spec.max);
  if (max <= min) return valueFor(normalized, spec);
  const raw = min + normalized * (max - min);
  return Math.min(Math.max(raw, min), max);
};

/**
 * Разрешение конфликта между вкладами разных источников в один параметр.
 * Побеждает высший приоритет; при равенстве приоритетов вклады складываются
 * (режим «additive») и результат обрезается в диапазон параметра.
 *
 * Нужен приложению: движок stateless, а «свист» и «ладонь» тянут
 * `voice.pitch` в разные стороны (docs/INPUT-BUS.md §8, п. 2) — каждый
 * источник приходит своим событием, и держать обе стороны движок не может.
 * Приложение хранит последний вклад каждого источника по параметрам и
 * зовёт эту функцию.
 *
 * Значение результата пересчитывается из `normalized` по диапазону `spec`,
 * а не берётся из вклада: вклад может быть устаревшим, а результат должен
 * соответствовать шкале 0…1, из которой он сложен.
 *
 * @param contributions вклады одного параметра
 * @param spec         описание параметра: в его диапазон отображается результат
 */
export const resolveConflict = (
  contributions: readonly BindingResolution[],
  spec: ParamSpec,
): BindingResolution | null => {
  const first = contributions[0];
  if (first === undefined) return null;

  for (const contribution of contributions) {
    if (contribution.paramId !== first.paramId) {
      // Программерская ошибка, а не сбой в рантайме: вклады разных
      // параметров в одной куче означают, что вызов собран неправильно.
      throw new Error(
        `resolveConflict: вклады относятся к разным параметрам («${first.paramId}» и «${contribution.paramId}»)`,
      );
    }
  }

  const { priority, normalized, winners } = resolveGroup(contributions);
  const winner = winners[0];

  return {
    paramId: first.paramId,
    normalized,
    value: valueFor(normalized, spec),
    // При «сложить» вкладов несколько, а результат один: источник и канал
    // берутся у первого победившего вклада в порядке массива.
    source: winner?.source ?? first.source,
    channel: winner?.channel ?? first.channel,
    priority,
  };
};

/**
 * Создание движка.
 *
 * @param bindings привязки: единственное место, где решено «что на что»
 * @param params   банк параметров: значения приводятся к его диапазонам
 */
export const createBindingEngine = (
  bindings: readonly Binding[],
  params: ParamBank,
): BindingEngine => {
  const apply = (
    event: InputEvent,
    axisRange?: AxisRange,
  ): readonly BindingResolution[] => {
    // Триггер не маппится в ось (docs/INPUT-BUS.md §5, п. 4): удар не должен
    // превращаться в громкость. У триггера свой канал действия
    // (`note.trigger`, `pattern.clear`, `mode.next`) — это работа application.
    if (event.kind !== 'axis') return EMPTY_RESULT;

    // Ось приходит в шкале канала: форма известна из описания канала.
    const axis = normalizeAxis(event.value, axisRange);

    // Привязки, подходящие под событие, сгруппированы по параметру:
    // конфликт живёт внутри группы, а не внутри списка.
    const groups = new Map<ParamId, Binding[]>();
    for (const binding of bindings) {
      if (!binding.enabled) continue;
      if (binding.source !== event.source) continue;
      if (binding.channel !== event.channel) continue;
      const group = groups.get(binding.target);
      if (group) {
        group.push(binding);
      } else {
        groups.set(binding.target, [binding]);
      }
    }
    if (groups.size === 0) return EMPTY_RESULT;

    const resolutions: BindingResolution[] = [];
    for (const [paramId, group] of groups) {
      const spec = params.get(paramId);
      if (!spec) {
        // Привязка в никуда: параметра нет в банке. Молча игнорируем —
        // это должно быть видно в UI как «привязка в никуда», а не
        // ронять весь движок одним опечатанным id.
        continue;
      }
      if (!Number.isFinite(spec.min) || !Number.isFinite(spec.max)) {
        // Битый диапазон в банке: привязку игнорируем, как и отсутствующий
        // параметр.
        continue;
      }

      // Вклад каждой привязки в параметр: кто сильнее тянет.
      const items = group.map((binding) => ({
        priority: binding.priority,
        normalized: applyTransform(axis, binding.transform),
        // Окно привязки едет с ней: у победителя группы своё окно, и
        // результат раскладывается в него, а не в весь диапазон параметра.
        span: binding.transform.span,
        source: binding.source,
        channel: binding.channel,
      }));

      const { priority, normalized, winners } = resolveGroup(items);
      const first = winners[0];
      const span = first?.span;

      resolutions.push({
        paramId,
        normalized,
        // Значение параметра — в окне привязки, если оно задано, иначе в
        // всём диапазоне параметра. Окно обрезается диапазоном параметра:
        // банк — язык инструмента, привязка не может выйти за него. Клип
        // здесь последний рубеж: «перелёт» остаётся виден в normalized.
        value: span !== undefined
          ? valueForSpan(normalized, span, spec)
          : valueFor(normalized, spec),
        source: first?.source ?? event.source,
        channel: first?.channel ?? event.channel,
        priority,
      });
    }

    // Порядок результатов — по paramId: список не должен зависеть от
    // порядка привязок (тесты и UI стабильны).
    resolutions.sort((a, b) => (a.paramId < b.paramId ? -1 : a.paramId > b.paramId ? 1 : 0));

  return resolutions;
};

  return { apply };
};
