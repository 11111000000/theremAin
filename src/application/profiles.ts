/**
 * Профили: сохранение набора привязок (FR-20).
 *
 * Профиль — это «что на что влияет»: привязки осей и действия. Хранится в
 * localStorage — единственное место проекта, где это разрешено: домену
 * хранилище запрещено линтером, а интерфейс не должен знать про хранение.
 *
 * Чтение — недоверчивое: localStorage может содержать что угодно (старая
 * версия схемы, ручная правка, чужой код вкладки). Битая запись не роняет
 * загрузку — она отбрасывается, как и битое событие шины.
 */

import type { ActionBinding, Binding, Curve, Transform } from '~/domain/binding/types';
import type { ActionId } from '~/domain/params/types';

/** Ключ хранилища: версия в имени — на случай смены схемы. */
const STORAGE_KEY = 'theremain.profiles.v1';

/** Ключ активного профиля. */
const ACTIVE_KEY = 'theremain.profiles.active.v1';

/** Профиль: имя и набор привязок. */
export type Profile = {
  readonly name: string;
  readonly bindings: readonly Binding[];
  readonly actionBindings: readonly ActionBinding[];
};

/** Допустимые кривые трансформации. */
const CURVES: readonly Curve[] = ['linear', 'exp', 'log'];

/** Известные действия звука: неизвестное имя — битая привязка. */
const ACTIONS: readonly ActionId[] = ['percussion.hit'];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const isBool = (value: unknown): value is boolean => typeof value === 'boolean';

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const isString = (value: unknown): value is string => typeof value === 'string';

/** Трансформация: недоверчивое чтение со значениями по умолчанию. */
const sanitizeTransform = (raw: unknown): Transform => {
  const source = isRecord(raw) ? raw : {};
  const curve = CURVES.find((candidate) => candidate === source.curve) ?? 'linear';
  const deadzone = isFiniteNumber(source.deadzone) ? Math.min(Math.max(source.deadzone, 0), 0.5) : 0.05;
  const gain = isFiniteNumber(source.gain) ? Math.min(Math.max(source.gain, 0), 4) : 1;
  return {
    invert: isBool(source.invert) ? source.invert : false,
    curve,
    deadzone,
    gain,
    clamp: isBool(source.clamp) ? source.clamp : true,
  };
};

/** Привязка оси: null — запись битая, а не «починить как-нибудь». */
const sanitizeBinding = (raw: unknown): Binding | null => {
  if (!isRecord(raw)) return null;
  if (!isString(raw.id) || !isString(raw.source) || !isString(raw.channel) || !isString(raw.target)) {
    return null;
  }
  if (!isBool(raw.enabled) || !isFiniteNumber(raw.priority)) return null;
  return {
    id: raw.id,
    source: raw.source,
    channel: raw.channel,
    target: raw.target,
    transform: sanitizeTransform(raw.transform),
    enabled: raw.enabled,
    priority: raw.priority,
  };
};

/** Привязка действия: null — запись битая. */
const sanitizeActionBinding = (raw: unknown): ActionBinding | null => {
  if (!isRecord(raw)) return null;
  if (!isString(raw.id) || !isString(raw.source) || !isString(raw.channel)) return null;
  const action = ACTIONS.find((candidate) => candidate === raw.action);
  if (action === undefined) return null;
  if (!isBool(raw.enabled) || !isFiniteNumber(raw.priority)) return null;
  return {
    id: raw.id,
    source: raw.source,
    channel: raw.channel,
    action,
    enabled: raw.enabled,
    priority: raw.priority,
  };
};

const sanitizeProfile = (raw: unknown, name: string): Profile | null => {
  if (!isRecord(raw) || !Array.isArray(raw.bindings) || !Array.isArray(raw.actionBindings)) {
    return null;
  }
  const bindings = raw.bindings
    .map((item) => sanitizeBinding(item))
    .filter((item): item is Binding => item !== null);
  const actionBindings = raw.actionBindings
    .map((item) => sanitizeActionBinding(item))
    .filter((item): item is ActionBinding => item !== null);
  // Профиль без единой привязки — это не профиль, а мусор от старой схемы:
  // загрузка такого «сбросила бы» инструмент в тишину.
  if (bindings.length === 0 && actionBindings.length === 0) return null;
  return { name, bindings, actionBindings };
};

/** Хранилище, которое не бросает: приватный режим и переполнение — не сбой. */
const readStorage = (key: string): string | null => {
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
};

const writeStorage = (key: string, value: string): void => {
  try {
    globalThis.localStorage?.setItem(key, value);
  } catch {
    /* хранилище недоступно: профиль просто не сохранится */
  }
};

/** Все сохранённые профили. */
export const loadProfiles = (): readonly Profile[] => {
  const raw = readStorage(STORAGE_KEY);
  if (raw === null) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return [];
    const profilesByName: Record<string, unknown> = isRecord(parsed.profiles) ? parsed.profiles : {};
    if (!Array.isArray(parsed.order)) {
      return [];
    }
    return parsed.order
      .filter(isString)
      .map((name) => sanitizeProfile(profilesByName[name], name))
      .filter((profile): profile is Profile => profile !== null);
  } catch {
    return [];
  }
};

/** Заменить все сохранённые профили. */
export const saveProfiles = (profiles: readonly Profile[]): void => {
  const byName: Record<string, unknown> = {};
  for (const profile of profiles) byName[profile.name] = profile;
  writeStorage(STORAGE_KEY, JSON.stringify({
    profiles: byName,
    order: profiles.map((profile) => profile.name),
  }));
};

/** Имя активного профиля: восстанавливается при перезагрузке (FR-20). */
export const loadActiveProfileName = (): string | null => {
  const name = readStorage(ACTIVE_KEY);
  return name !== null && name !== '' ? name : null;
};

export const saveActiveProfileName = (name: string | null): void => {
  writeStorage(ACTIVE_KEY, name ?? '');
};

/** Экспорт профиля JSON-строкой. */
export const exportProfile = (profile: Profile): string =>
  JSON.stringify(profile, null, 2);

/** Импорт профиля из JSON: null — строка не профиль. */
export const importProfile = (json: string): Profile | null => {
  try {
    const parsed: unknown = JSON.parse(json);
    if (!isRecord(parsed) || !isString(parsed.name)) return null;
    return sanitizeProfile(parsed, parsed.name);
  } catch {
    return null;
  }
};
