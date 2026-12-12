import { describe, expect, it } from 'vitest';

import { createBindingEngine, resolveConflict } from '~/domain/binding/engine';
import type { BindingResolution } from '~/domain/binding/engine';
import type { Binding, Transform } from '~/domain/binding/types';
import type { AxisEvent, TriggerEvent } from '~/domain/bus/types';
import type { ParamBank, ParamSpec } from '~/domain/params/types';

/** Трансформация по умолчанию для тестов: тождество, без мёртвой зоны. */
const identityTransform: Transform = {
  invert: false,
  curve: 'linear',
  deadzone: 0,
  gain: 1,
  clamp: true,
};

/** Биполярный диапазон канала: как его объявляет адаптер. */
const bipolar = { min: -1, max: 1 } as const;

const makeBinding = (
  target: string,
  overrides: {
    readonly id?: string;
    readonly source?: string;
    readonly channel?: string;
    readonly transform?: Transform;
    readonly enabled?: boolean;
    readonly priority?: number;
  } = {},
): Binding => ({
  id: overrides.id ?? 'b1',
  source: overrides.source ?? 'mic',
  channel: overrides.channel ?? 'mic.level',
  target,
  transform: overrides.transform ?? identityTransform,
  enabled: overrides.enabled ?? true,
  priority: overrides.priority ?? 10,
});

const makeParam = (
  overrides: {
    readonly id?: string;
    readonly label?: string;
    readonly min?: number;
    readonly max?: number;
    readonly default?: number;
    readonly rampMs?: number;
    readonly group?: ParamSpec['group'];
  } = {},
): ParamSpec => ({
  id: overrides.id ?? 'voice.level',
  label: overrides.label ?? 'Громкость голоса',
  min: overrides.min ?? 0,
  max: overrides.max ?? 1,
  default: overrides.default ?? 0,
  rampMs: overrides.rampMs ?? 30,
  group: overrides.group ?? 'mix',
});

const makeBank = (...specs: readonly ParamSpec[]): ParamBank =>
  new Map<string, ParamSpec>(specs.map((spec) => [spec.id, spec] as const));

const makeAxis = (
  overrides: {
    readonly source?: string;
    readonly channel?: string;
    readonly value?: number;
    readonly tsMs?: number;
    readonly confidence?: number;
  } = {},
): AxisEvent => ({
  kind: 'axis',
  source: overrides.source ?? 'mic',
  channel: overrides.channel ?? 'mic.level',
  value: overrides.value ?? 0.5,
  tsMs: overrides.tsMs ?? 1000,
  confidence: overrides.confidence ?? 1,
});

const makeTrigger = (
  overrides: {
    readonly source?: string;
    readonly channel?: string;
    readonly tsMs?: number;
    readonly strength?: number;
  } = {},
): TriggerEvent => ({
  kind: 'trigger',
  source: overrides.source ?? 'mic',
  channel: overrides.channel ?? 'mic.hit',
  tsMs: overrides.tsMs ?? 1000,
  strength: overrides.strength ?? 1,
});

/** Вклад источника в параметр: как его накапливает приложение. */
const makeResolution = (
  overrides: {
    readonly paramId?: string;
    readonly normalized?: number;
    readonly value?: number;
    readonly source?: string;
    readonly channel?: string;
    readonly priority?: number;
  } = {},
): BindingResolution => ({
  paramId: overrides.paramId ?? 'voice.pitch',
  normalized: overrides.normalized ?? 0.5,
  value: overrides.value ?? 0,
  source: overrides.source ?? 'mic',
  channel: overrides.channel ?? 'mic.pitch',
  priority: overrides.priority ?? 10,
});

describe('createBindingEngine', () => {
  it('срабатывает по совпадению source + channel', () => {
    const engine = createBindingEngine(
      [makeBinding('voice.level')],
      makeBank(makeParam()),
    );

    const result = engine.apply(makeAxis({ value: 0.5 }));

    expect(result).toHaveLength(1);
    expect(result[0]?.paramId).toBe('voice.level');
    expect(result[0]?.normalized).toBeCloseTo(0.5, 12);
    expect(result[0]?.value).toBeCloseTo(0.5, 12);
    expect(result[0]?.source).toBe('mic');
    expect(result[0]?.channel).toBe('mic.level');
    expect(result[0]?.priority).toBe(10);
  });

  it('разбирает ось по диапазону канала, а не по знаку', () => {
    const engine = createBindingEngine(
      [makeBinding('voice.level')],
      makeBank(makeParam()),
    );

    // Без диапазона ноль — низ шкалы.
    expect(engine.apply(makeAxis({ value: 0 }))[0]?.normalized).toBeCloseTo(0, 12);
    // С биполярным диапазоном ноль — центр шкалы.
    expect(engine.apply(makeAxis({ value: 0 }), bipolar)[0]?.normalized).toBeCloseTo(0.5, 12);
    expect(engine.apply(makeAxis({ value: -1 }), bipolar)[0]?.normalized).toBeCloseTo(0, 12);
    expect(engine.apply(makeAxis({ value: 1 }), bipolar)[0]?.normalized).toBeCloseTo(1, 12);
  });

  it('игнорирует выключенную привязку', () => {
    const engine = createBindingEngine(
      [makeBinding('voice.level', { enabled: false })],
      makeBank(makeParam()),
    );

    expect(engine.apply(makeAxis())).toHaveLength(0);
  });

  it('переводит ось в диапазон параметра', () => {
    const engine = createBindingEngine(
      [makeBinding('voice.pitch')],
      makeBank(makeParam({ id: 'voice.pitch', min: 36, max: 96, group: 'voice' })),
    );

    expect(engine.apply(makeAxis({ value: 0 }))[0]?.value).toBeCloseTo(36, 12);
    expect(engine.apply(makeAxis({ value: 0.5 }))[0]?.value).toBeCloseTo(66, 12);
    expect(engine.apply(makeAxis({ value: 1 }))[0]?.value).toBeCloseTo(96, 12);
  });

  it('переводит ось в диапазон с отрицательным низом', () => {
    const engine = createBindingEngine(
      [makeBinding('space.pan')],
      makeBank(makeParam({ id: 'space.pan', min: -1, max: 1, group: 'space' })),
    );

    expect(engine.apply(makeAxis({ value: 0 }))[0]?.value).toBeCloseTo(-1, 12);
    expect(engine.apply(makeAxis({ value: 0.5 }))[0]?.value).toBeCloseTo(0, 12);
    expect(engine.apply(makeAxis({ value: 1 }))[0]?.value).toBeCloseTo(1, 12);
  });

  it('при конфликте побеждает привязка с большим приоритетом', () => {
    const engine = createBindingEngine(
      [
        makeBinding('voice.level', { id: 'low', priority: 10 }),
        makeBinding('voice.level', {
          id: 'high',
          priority: 20,
          transform: { ...identityTransform, gain: 0.5 },
        }),
      ],
      makeBank(makeParam()),
    );

    const result = engine.apply(makeAxis({ value: 0.5 }));

    // Одна привязка на параметр — один результат.
    expect(result).toHaveLength(1);
    // Победила привязка с приоритетом 20: её вклад 0.5 × 0.5 = 0.25.
    expect(result[0]?.priority).toBe(20);
    expect(result[0]?.normalized).toBeCloseTo(0.25, 12);
    expect(result[0]?.value).toBeCloseTo(0.25, 12);
  });

  it('при равных приоритетах значения суммируются и обрезаются', () => {
    const engine = createBindingEngine(
      [
        makeBinding('voice.level', { id: 'a' }),
        makeBinding('voice.level', { id: 'b' }),
      ],
      makeBank(makeParam()),
    );

    const summed = engine.apply(makeAxis({ value: 0.3 }));
    // 0.3 + 0.3 = 0.6 — в диапазоне, обрезки не происходит.
    expect(summed).toHaveLength(1);
    expect(summed[0]?.normalized).toBeCloseTo(0.6, 12);
    expect(summed[0]?.value).toBeCloseTo(0.6, 12);

    const overshoot = engine.apply(makeAxis({ value: 0.6 }));
    // 0.6 + 0.6 = 1.2 — шкала одна, поэтому сумма обрезается единицей.
    expect(overshoot[0]?.normalized).toBeCloseTo(1, 12);
    expect(overshoot[0]?.value).toBeCloseTo(1, 12);
  });

  it('не маппит триггер в ось', () => {
    const engine = createBindingEngine(
      [makeBinding('voice.level', { channel: 'mic.hit' })],
      makeBank(makeParam()),
    );

    expect(engine.apply(makeTrigger())).toHaveLength(0);
  });

  it('игнорирует привязку в никуда — параметра нет в банке', () => {
    const engine = createBindingEngine(
      [makeBinding('voice.nonexistent')],
      makeBank(makeParam()),
    );

    expect(engine.apply(makeAxis())).toHaveLength(0);
  });

  it('не срабатывает на чужом канале', () => {
    const engine = createBindingEngine(
      [makeBinding('voice.level', { channel: 'mic.pitch' })],
      makeBank(makeParam()),
    );

    expect(engine.apply(makeAxis({ channel: 'mic.level' }))).toHaveLength(0);
  });

  it('не срабатывает на чужом источнике', () => {
    const engine = createBindingEngine(
      [makeBinding('voice.level', { source: 'camera' })],
      makeBank(makeParam()),
    );

    expect(engine.apply(makeAxis({ source: 'mic' }))).toHaveLength(0);
  });

  it('даёт по одному результату на параметр в детерминированном порядке', () => {
    const engine = createBindingEngine(
      [
        makeBinding('voice.pitch', { id: 'pitch' }),
        makeBinding('voice.level', { id: 'level' }),
      ],
      makeBank(
        makeParam({ id: 'voice.pitch', min: 36, max: 96, group: 'voice' }),
        makeParam({ id: 'voice.level' }),
      ),
    );

    const result = engine.apply(makeAxis());

    expect(result).toHaveLength(2);
    // Порядок — по paramId, а не по порядку привязок.
    expect(result.map((resolution) => resolution.paramId)).toEqual([
      'voice.level',
      'voice.pitch',
    ]);
  });

  it('прогоняет трансформацию привязки', () => {
    const engine = createBindingEngine(
      [
        makeBinding('voice.level', {
          transform: { invert: true, curve: 'exp', deadzone: 0.2, gain: 2, clamp: true },
        }),
      ],
      makeBank(makeParam()),
    );

    // 0.3 → инверсия 0.7 → exp 0.49 → deadzone (0.49 − 0.2) / 0.8 = 0.3625
    // → gain 2 → 0.725.
    const result = engine.apply(makeAxis({ value: 0.3 }));

    expect(result[0]?.normalized).toBeCloseTo(0.725, 12);
    expect(result[0]?.value).toBeCloseTo(0.725, 12);
  });

  it('при выключенном clamp оставляет перелёт в normalized, а значение в диапазоне', () => {
    const engine = createBindingEngine(
      [
        makeBinding('voice.level', {
          transform: { ...identityTransform, gain: 2, clamp: false },
        }),
      ],
      makeBank(makeParam()),
    );

    const result = engine.apply(makeAxis({ value: 0.75 }));

    expect(result[0]?.normalized).toBeCloseTo(1.5, 12);
    expect(result[0]?.value).toBeCloseTo(1, 12);
  });

  it('не падает на пустом списке привязок', () => {
    const engine = createBindingEngine([], makeBank(makeParam()));

    expect(engine.apply(makeAxis())).toHaveLength(0);
  });
});

describe('createBindingEngine — окно привязки (span)', () => {
  const pitchWide = makeParam({ id: 'voice.pitch', min: 36, max: 96, group: 'voice' });

  it('span сужает диапазон: ось 0…1 раскладывается в окно, а не в весь параметр', () => {
    const engine = createBindingEngine(
      [makeBinding('voice.pitch', {
        transform: {
          invert: false,
          curve: 'linear',
          deadzone: 0,
          gain: 1,
          clamp: true,
          span: { min: 48, max: 72 },
        },
      })],
      makeBank(pitchWide),
    );

    const at0 = engine.apply(makeAxis({ value: 0 }));
    const atHalf = engine.apply(makeAxis({ value: 0.5 }));
    const at1 = engine.apply(makeAxis({ value: 1 }));

    expect(at0[0]?.value).toBe(48);
    expect(atHalf[0]?.value).toBe(60);
    expect(at1[0]?.value).toBe(72);
  });

  it('span обрезается диапазоном параметра', () => {
    const engine = createBindingEngine(
      [makeBinding('voice.pitch', {
        transform: {
          invert: false,
          curve: 'linear',
          deadzone: 0,
          gain: 1,
          clamp: true,
          span: { min: 20, max: 200 },
        },
      })],
      makeBank(pitchWide),
    );

    expect(engine.apply(makeAxis({ value: 0 }))[0]?.value).toBe(36);
    expect(engine.apply(makeAxis({ value: 1 }))[0]?.value).toBe(96);
  });

  it('без span значение раскладывается в весь диапазон параметра', () => {
    const engine = createBindingEngine([makeBinding('voice.pitch')], makeBank(pitchWide));
    expect(engine.apply(makeAxis({ value: 0.5 }))[0]?.value).toBe(66);
  });
});

describe('resolveConflict', () => {
  const pitch = makeParam({ id: 'voice.pitch', min: 36, max: 96, group: 'voice' });

  it('на пустой список вкладов отвечает null', () => {
    expect(resolveConflict([], pitch)).toBeNull();
  });

  it('с единственным вкладом отдаёт его самого, обрезая значение в диапазон', () => {
    const result = resolveConflict(
      [makeResolution({ normalized: 0.5, source: 'mic', channel: 'mic.pitch', priority: 20 })],
      pitch,
    );

    expect(result?.paramId).toBe('voice.pitch');
    expect(result?.normalized).toBeCloseTo(0.5, 12);
    // 36 + 0.5 × 60 = 66.
    expect(result?.value).toBeCloseTo(66, 12);
    expect(result?.source).toBe('mic');
    expect(result?.channel).toBe('mic.pitch');
    expect(result?.priority).toBe(20);

    // Вклад с перелётом: значение всё равно внутри диапазона параметра.
    const overshoot = resolveConflict(
      [makeResolution({ normalized: 1.5 })],
      pitch,
    );
    expect(overshoot?.normalized).toBeCloseTo(1.5, 12);
    expect(overshoot?.value).toBeCloseTo(96, 12);
  });

  it('при разных приоритетах побеждает наибольший, остальные отбрасываются', () => {
    const result = resolveConflict(
      [
        makeResolution({
          normalized: 0.8,
          source: 'mic',
          channel: 'mic.pitch',
          priority: 20,
        }),
        makeResolution({
          normalized: 0.3,
          source: 'camera',
          channel: 'camera.height',
          priority: 30,
        }),
      ],
      pitch,
    );

    expect(result?.priority).toBe(30);
    expect(result?.normalized).toBeCloseTo(0.3, 12);
    // 36 + 0.3 × 60 = 54.
    expect(result?.value).toBeCloseTo(54, 12);
    expect(result?.source).toBe('camera');
    expect(result?.channel).toBe('camera.height');
  });

  it('при равных приоритетах складывает вклады в шкале 0…1 и обрезает результат', () => {
    const result = resolveConflict(
      [
        makeResolution({
          normalized: 0.4,
          source: 'mic',
          channel: 'mic.pitch',
          priority: 20,
        }),
        makeResolution({
          normalized: 0.5,
          source: 'camera',
          channel: 'camera.height',
          priority: 20,
        }),
      ],
      pitch,
    );

    expect(result?.normalized).toBeCloseTo(0.9, 12);
    // 36 + 0.9 × 60 = 90.
    expect(result?.value).toBeCloseTo(90, 12);
    expect(result?.priority).toBe(20);
    // Источник и канал — у первого вклада в массиве: порядок детерминирован.
    expect(result?.source).toBe('mic');
    expect(result?.channel).toBe('mic.pitch');

    // Сумма выше 1: шкала одна, поэтому сумма обрезается единицей, а
    // значение параметра — диапазоном.
    const overshoot = resolveConflict(
      [
        makeResolution({ normalized: 0.8, priority: 20 }),
        makeResolution({ normalized: 0.8, priority: 20 }),
      ],
      pitch,
    );
    expect(overshoot?.normalized).toBeCloseTo(1, 12);
    expect(overshoot?.value).toBeCloseTo(96, 12);
  });

  it('бросает ошибку, если вклады относятся к разным параметрам', () => {
    expect(() =>
      resolveConflict(
        [
          makeResolution({ paramId: 'voice.pitch' }),
          makeResolution({ paramId: 'voice.level' }),
        ],
        pitch,
      ),
    ).toThrow(/разным параметрам/);
  });
});
