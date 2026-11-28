import { describe, expect, it } from 'vitest';

import { onboardingView } from '~/presentation/onboarding';

describe('представление онбординга', () => {
  it('три шага: свист, нащёкивание, привязки', () => {
    const view = onboardingView();
    expect(view.steps).toHaveLength(3);
    expect(view.steps[0]?.title).toContain('Свист');
    expect(view.steps[1]?.title).toContain('Нащёкивание');
    expect(view.steps[2]?.title).toContain('привязки');
    expect(view.buttonText).toBe('Понятно, играем');
  });
});
