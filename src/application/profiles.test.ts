import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  exportProfile,
  importProfile,
  loadActiveProfileName,
  loadProfiles,
  saveActiveProfileName,
  saveProfiles,
} from '~/application/profiles';
import type { Profile } from '~/application/profiles';
import { defaultTransform } from '~/domain/binding/types';
import type { Binding } from '~/domain/binding/types';

const binding = (channel: string, target: string): Binding => ({
  id: `mic.${channel}->${target}`,
  source: 'mic',
  channel,
  target,
  transform: { ...defaultTransform },
  enabled: true,
  priority: 5,
});

const profile = (name: string): Profile => ({
  name,
  bindings: [binding('mic.level', 'voice.level')],
  actionBindings: [{
    id: 'mic.mic.hit=>percussion.hit',
    source: 'mic',
    channel: 'mic.hit',
    action: 'percussion.hit',
    enabled: true,
    priority: 10,
  }],
});

let storage: Record<string, string> = {};

afterEach(() => {
  storage = {};
  vi.unstubAllGlobals();
});

const stubStorage = (): void => {
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage[key] ?? null,
    setItem: (key: string, value: string) => {
      storage[key] = value;
    },
  });
};

describe('профили', () => {
  it('сохраняет и загружает профиль без потерь', () => {
    stubStorage();
    saveProfiles([profile('Мой')]);
    expect(loadProfiles()).toEqual([profile('Мой')]);
  });

  it('без хранилища загрузка — пустой список, сохранение — тишина', () => {
    expect(loadProfiles()).toEqual([]);
    expect(() => saveProfiles([profile('Мой')])).not.toThrow();
  });

  it('битый JSON — пустой список', () => {
    stubStorage();
    storage['theremain.profiles.v1'] = '{нет';
    expect(loadProfiles()).toEqual([]);
  });

  it('записи с битыми привязками отбрасываются, годные остаются', () => {
    stubStorage();
    storage['theremain.profiles.v1'] = JSON.stringify({
      profiles: {
        'битый': { name: 'битый', bindings: [{ id: 42 }], actionBindings: [] },
        'годный': { name: 'годный', bindings: [binding('mic.level', 'voice.level')], actionBindings: [] },
      },
      order: ['битый', 'годный'],
    });
    const profiles = loadProfiles();
    expect(profiles).toHaveLength(1);
    expect(profiles[0]?.name).toBe('годный');
  });

  it('трансформация читается недоверчиво, но не теряет типы', () => {
    stubStorage();
    storage['theremain.profiles.v1'] = JSON.stringify({
      profiles: {
        p: {
          name: 'p',
          bindings: [{
            id: 'x', source: 'mic', channel: 'mic.level', target: 'voice.level',
            transform: { invert: true, curve: 'кривая', deadzone: 9, gain: 'много', clamp: false },
            enabled: true,
            priority: 3,
          }],
          actionBindings: [],
        },
      },
      order: ['p'],
    });
    const loaded = loadProfiles()[0]?.bindings[0];
    expect(loaded?.transform).toEqual({
      invert: true,
      curve: 'linear', // неизвестная кривая → линейная
      deadzone: 0.5, // зажато в 0…0.5
      gain: 1, // не число → дефолт
      clamp: false,
    });
  });

  it('активный профиль восстанавливается после перезагрузки', () => {
    stubStorage();
    expect(loadActiveProfileName()).toBeNull();
    saveActiveProfileName('Мой');
    expect(loadActiveProfileName()).toBe('Мой');
    saveActiveProfileName(null);
    expect(loadActiveProfileName()).toBeNull();
  });

  it('экспорт и импорт проходят через JSON без потерь', () => {
    const p = profile('Гость');
    const json = exportProfile(p);
    expect(importProfile(json)).toEqual(p);
  });

  it('импорт битого JSON и не-профиля — null', () => {
    expect(importProfile('{нет')).toBeNull();
    expect(importProfile(JSON.stringify({ hello: 1 }))).toBeNull();
    expect(importProfile(JSON.stringify({ name: 42 }))).toBeNull();
  });
});
