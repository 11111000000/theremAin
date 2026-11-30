import { describe, expect, it } from 'vitest';

import { shellPlan } from '~/presentation/shell';

/**
 * Элементы в плане — заглушки: в проекте нет jsdom, и проверять надо
 * структуру плана, а не узлы.
 */
const fake = (text: string): HTMLElement => ({ textContent: text } as HTMLElement);

describe('план экрана', () => {
  it('шапка, секции и «ещё» сохраняются в нужном порядке', () => {
    const plan = shellPlan({
      title: 'Термен',
      lede: 'Свист — высота.',
      sections: [
        { title: 'Сцена', element: fake('сцена') },
        { element: fake('ритм') },
      ],
      more: { summary: 'ещё: калибровка', elements: [fake('калибровка')] },
    });

    expect(plan.title).toBe('Термен');
    expect(plan.sections).toHaveLength(2);
    expect(plan.sections[0]?.title).toBe('Сцена');
    expect(plan.sections[1]?.title).toBeUndefined();
    expect(plan.more?.summary).toContain('ещё');
    expect(plan.more?.elements).toHaveLength(1);
  });

  it('без «ещё» план остаётся целостным', () => {
    const plan = shellPlan({ title: 'Термен', lede: '', sections: [] });
    expect(plan.more).toBeUndefined();
    expect(plan.sections).toEqual([]);
  });
});
