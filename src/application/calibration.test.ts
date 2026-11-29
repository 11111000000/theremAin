import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearPitchRange, loadPitchRange, savePitchRange } from '~/application/calibration';

let storage: Record<string, string> = {};

const stubStorage = (): void => {
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage[key] ?? null,
    setItem: (key: string, value: string) => {
      storage[key] = value;
    },
    removeItem: (key: string) => {
      delete storage[key];
    },
  });
};

afterEach(() => {
  storage = {};
  vi.unstubAllGlobals();
});

describe('калибровка: хранение диапазона', () => {
  it('без калибровки — null', () => {
    stubStorage();
    expect(loadPitchRange()).toBeNull();
  });

  it('сохранённый диапазон переживает «перезагрузку»', () => {
    stubStorage();
    savePitchRange({ minHz: 180, maxHz: 760 });
    expect(loadPitchRange()).toEqual({ minHz: 180, maxHz: 760 });
  });

  it('битая запись — не калибровано, а не падение', () => {
    stubStorage();
    storage['theremain.pitchRange.v1'] = '{не json';
    expect(loadPitchRange()).toBeNull();

    storage['theremain.pitchRange.v1'] = JSON.stringify({ minHz: 900, maxHz: 100 });
    expect(loadPitchRange()).toBeNull();

    storage['theremain.pitchRange.v1'] = JSON.stringify({ minHz: 10, maxHz: 9000 });
    expect(loadPitchRange()).toBeNull();
  });

  it('сброс возвращает штатный диапазон', () => {
    stubStorage();
    savePitchRange({ minHz: 180, maxHz: 760 });
    clearPitchRange();
    expect(loadPitchRange()).toBeNull();
  });

  it('битое хранилище — тишина, без исключений', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('broken');
      },
      setItem: () => {
        throw new Error('broken');
      },
      removeItem: () => {
        throw new Error('broken');
      },
    });
    expect(loadPitchRange()).toBeNull();
    expect(() => savePitchRange({ minHz: 200, maxHz: 800 })).not.toThrow();
    expect(() => clearPitchRange()).not.toThrow();
  });
});
