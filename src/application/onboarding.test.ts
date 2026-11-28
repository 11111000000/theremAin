import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadOnboarded, saveOnboarded } from '~/application/onboarding';

let storage: Record<string, string> = {};

afterEach(() => {
  storage = {};
  vi.unstubAllGlobals();
});

describe('онбординг: флаг «показывали»', () => {
  it('по умолчанию не показывали', () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined });
    expect(loadOnboarded()).toBe(false);
  });

  it('после сохранения — показывали, и переживает «перезагрузку»', () => {
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage[key] ?? null,
      setItem: (key: string, value: string) => {
        storage[key] = value;
      },
    });
    saveOnboarded();
    expect(loadOnboarded()).toBe(true);
  });

  it('битое хранилище — не показывали и не падаем', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('broken');
      },
      setItem: () => {
        throw new Error('broken');
      },
    });
    expect(loadOnboarded()).toBe(false);
    expect(() => saveOnboarded()).not.toThrow();
  });
});
