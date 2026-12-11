/**
 * Реестр адаптеров и привязок по умолчанию.
 *
 * Единственное место во всём проекте, которому положено знать про конкретные
 * адаптеры: сессия и интерфейс видят источники только через реестр. Поэтому
 * новый источник — это одна строка здесь, а не правка в каждом слое.
 *
 * Реестр не знает про звук: здесь только идентификаторы параметров. «Что на
 * что влияет» живёт исключительно в привязках (docs/INPUT-BUS.md §5, п. 1) —
 * иначе связь между источником и звуком снова оказалась бы зашита в коде.
 */

import type { AxisRange } from '~/domain/binding/transform';
import type { ActionBinding, Binding, Transform } from '~/domain/binding/types';
import { defaultTransform } from '~/domain/binding/types';
import type { Capability, ChannelScale, InputAdapter, SourceId } from '~/domain/bus/types';
import { createCameraAdapter } from '~/infrastructure/adapters/cameraAdapter';

export type Registry = {
  /** Источники входа: их сессия запускает и останавливает. */
  readonly adapters: readonly InputAdapter[];
  /** Все каналы всех источников — для редактора привязок. */
  readonly capabilities: readonly Capability[];
  /**
   * Рабочий диапазон канала: границы исходной шкалы оси.
   *
   * Диапазон принадлежит каналу, а не привязке, поэтому он и лежит рядом с
   * описанием канала. Без него движок не знает, как привести ось к 0…1, и у
   * биполярной оси ноль уехал бы в край шкалы.
   */
  readonly axisRange: (channel: string) => AxisRange | undefined;
  /**
   * Шкала канала: границы исходной шкалы оси.
   *
   * Шкала принадлежит каналу, а не привязке: одна и та же ось может вести
   * в разные параметры, и шкала у неё одна. Объявляет её адаптер (в
   * описании канала), реестр — только собирает и отдаёт.
   */
  readonly axisScale: (channel: string) => ChannelScale | undefined;
  /** Привязки по умолчанию: «что на что влияет» в первом запуске. */
  readonly bindings: readonly Binding[];
  /** Привязки действий: «какой триггер что вызывает». */
  readonly actionBindings: readonly ActionBinding[];
};

/**
 * Приоритет остальных привязок.
 *
 * Они дополняют высоту (тембр, дыхание, вибрато), но не перебивают её.
 */
const DEFAULT_PRIORITY = 5;

/**
 * Приоритет привязки удара.
 *
 * Микрофон — основной ритм-инструмент первого запуска: нащёкивание и
 * хлопок в профиле «Свист» (docs/INPUT-BUS.md §9) — это и есть ритм.
 */
const HIT_PRIORITY = 10;

/**
 * Приоритет ручных привязок термена: руки побеждают свист (INPUT-BUS §8:
 * камера 30, микрофон 20). Включил камеру — играешь руками; выключил —
 * свистом, без перенастройки.
 */
const HAND_PRIORITY = 30;

/**
 * Трансформация привязки высоты.
 *
 * Мёртвая зона здесь строго ноль, а не дефолтные 5%: ось высоты — уже
 * музыкальная шкала (полутоны), и отбрасывание 5% её размаха сдвинуло бы
 * весь инструмент на несколько полутонов, примерно на квинт. Свист, взятый
 * «на слух», перестал бы совпадать с голосом — настроить инструмент было бы
 * нельзя. Мёртвая зона нужна там, где шкала шумная (уровень, тембр), а не
 * там, где сигнал уже отфильтрован.
 */
const pitchTransform: Transform = {
  invert: false,
  curve: 'linear',
  deadzone: 0,
  gain: 1,
  clamp: true,
};

/** Привязка по умолчанию: канал источника → параметр. */
const makeBinding = (
  source: SourceId,
  channel: string,
  target: string,
  priority: number,
  transform: Transform,
): Binding => ({
  id: `${source}.${channel}->${target}`,
  source,
  channel,
  target,
  transform,
  enabled: true,
  priority,
});

/** Привязка действия по умолчанию: триггер источника → действие звука. */
const makeActionBinding = (
  source: SourceId,
  channel: string,
  action: ActionBinding['action'],
  priority: number,
): ActionBinding => ({
  id: `${source}.${channel}=>${action}`,
  source,
  channel,
  action,
  enabled: true,
  priority,
});

/**
 * Привязки по умолчанию — профиль «Термен + свист» (T3 плана «собрать
 * термен»). Руки — приоритет (INPUT-BUS §8: камера 30, микрофон 20):
 * камера включена — руки ведут, выключена — свист. Так инструмент
 * работает и с камерой, и без неё, и не «замерзает» без разрешения.
 */
/**
 * Ручные привязки термена: правая рука — высота, левая — громкость и
 * тембр. Deadzone у высоты ноль: мёртвая зона на музыкальной шкале
 * сдвигает строй, как и у свиста.
 */
const thereminBindings = (): readonly Binding[] => [
  makeBinding('camera', 'right.height', 'voice.pitch', HAND_PRIORITY, pitchTransform),
  makeBinding('camera', 'left.depth', 'voice.level', HAND_PRIORITY, defaultTransform),
  makeBinding('camera', 'left.openness', 'tone.cutoff', DEFAULT_PRIORITY, defaultTransform),
];

/**
 * Собрать реестр.
 *
 * Каждый вызов — новая карта: адаптеры и привязки состояние, и править их
 * на месте (сделать «профиль») нельзя, не разрушив общий.
 */
export const createRegistry = (): Registry => {
  // Терм-вокс: единственный источник — камера. Руки и есть инструмент;
  // свист, клавиши и датчики остаются модулями (и тестами), но в первый
  // запуск приложения их нет — «включил, нажал кнопку, машешь руками».
  const adapters: readonly InputAdapter[] = [createCameraAdapter()];

  const capabilities: readonly Capability[] = adapters.flatMap(
    (adapter) => adapter.capabilities,
  );

  // Диапазон оси принадлежит каналу, поэтому он и хранится здесь, рядом с
  // описанием канала, а не в привязке: одна и та же ось может вести в разные
  // параметры, и диапазон у неё один.
  const ranges = new Map<string, AxisRange>();
  for (const capability of capabilities) {
    if (capability.range) ranges.set(capability.channel, capability.range);
  }

  const axisRange = (channel: string): AxisRange | undefined => ranges.get(channel);

  const scales = new Map<string, ChannelScale>();
  for (const capability of capabilities) {
    if (capability.scale) scales.set(capability.channel, capability.scale);
  }

  const axisScale = (channel: string): ChannelScale | undefined => scales.get(channel);

  // Профиль по умолчанию — терменвокс: правая рука ведёт высоту, левая —
  // громкость и тембр. Щипок правой — удар перкуссии (ритм).
  const bindings: readonly Binding[] = thereminBindings();
  const actionBindings: readonly ActionBinding[] = [
    makeActionBinding('camera', 'right.pinch', 'percussion.hit', HIT_PRIORITY),
  ];

  return { adapters, capabilities, axisRange, axisScale, bindings, actionBindings };
};
