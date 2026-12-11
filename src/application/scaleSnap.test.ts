import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  createScaleHolder,
  loadScaleSetting,
  saveScaleSetting,
} from '~/application/scaleSnap';

let storage: Record<string, string> = {};

afterEach(() => {
  storage = {};
  vi.unstubAllGlobals();
});

describe('настройка лада', () => {
  it('по умолчанию — пентатоника от до: новичок не может сыграть плохо', () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined });
    expect(loadScaleSetting()).toEqual({ kind: 'pentatonic', tonic: 0 });
  });

  it('сохраняется и читается с выдержкой перезагрузки', () => {
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage[key] ?? null,
      setItem: (key: string, value: string) => {
        storage[key] = value;
      },
    });
    saveScaleSetting({ kind: 'pentatonic', tonic: 9 });
    expect(loadScaleSetting()).toEqual({ kind: 'pentatonic', tonic: 9 });
  });

  it('битая запись — дефолт: пентатоника от до', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => JSON.stringify({ kind: 'blues', tonic: 42 }),
      setItem: () => undefined,
    });
    expect(loadScaleSetting()).toEqual({ kind: 'pentatonic', tonic: 0 });
  });

  it('холдер меняет настройку без пересоздания', () => {
    const holder = createScaleHolder({ kind: 'free', tonic: 0 });
    holder.set({ kind: 'major', tonic: 7 });
    expect(holder.get()).toEqual({ kind: 'major', tonic: 7 });
  });
});
