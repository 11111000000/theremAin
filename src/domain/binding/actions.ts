import type { ActionBinding } from '~/domain/binding/types';
import type { TriggerEvent } from '~/domain/bus/types';
import type { ActionId } from '~/domain/params/types';

/**
 * Маршрут триггера: какие действия звука должны сработать.
 *
 * Триггер не проходит через движок осей (docs/INPUT-BUS.md §5, п. 4): у
 * удара нет «значения громкости». Его маршрут — отдельный список
 * привязок «триггер → действие», и решает он те же правила: только
 * включённые, только свой источник, при конфликте — высший приоритет.
 */
export const routeActions = (
  actionBindings: readonly ActionBinding[],
  event: TriggerEvent,
): readonly ActionId[] => {
  // На одно действие — один победивший привязка: два источника, стучащие
  // в один барабан, должны дать один удар, а не два.
  const winnersByAction = new Map<ActionId, ActionBinding>();
  for (const binding of actionBindings) {
    if (!binding.enabled) continue;
    if (binding.source !== event.source) continue;
    if (binding.channel !== event.channel) continue;
    const existing = winnersByAction.get(binding.action);
    if (existing === undefined || binding.priority > existing.priority) {
      winnersByAction.set(binding.action, binding);
    }
  }

  return [...winnersByAction.values()]
    .sort((a, b) => b.priority - a.priority)
    .map((binding) => binding.action);
};
