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
import type { PitchRange } from '~/domain/audio/calibration';
import { DEFAULT_PITCH_TUNE } from '~/domain/audio/pitchTracker';
import { createMicAdapter } from '~/infrastructure/adapters/micAdapter';
import { createMotionAdapter } from '~/infrastructure/adapters/motionAdapter';
import { createKeysAdapter } from '~/infrastructure/adapters/keysAdapter';
import { createPointerAdapter } from '~/infrastructure/adapters/pointerAdapter';
import { createCameraAdapter } from '~/infrastructure/adapters/cameraAdapter';
import { createGamepadAdapter } from '~/infrastructure/adapters/gamepadAdapter';
import { createMidiAdapter } from '~/infrastructure/adapters/midiAdapter';
import { createLightAdapter } from '~/infrastructure/adapters/lightAdapter';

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
 * Приоритет привязки высоты.
 *
 * Выше остальных: когда к `voice.pitch` добавят привязку другого источника
 * (редактор привязок, M3), микрофон должен побеждать — «свист» и есть
 * основной способ играть на этом инструменте.
 */
const PITCH_PRIORITY = 10;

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
 * Привязки по умолчанию — профиль «Свист» (docs/INPUT-BUS.md §9).
 *
 * Их набор зафиксирован постановкой: свист задаёт высоту, громкость — тишину
 * голоса, яркость — тембр, дыхание — шумовой слой, вибрато — модуляцию.
 */
const defaultBindings = (source: SourceId): readonly Binding[] => [
  makeBinding(source, 'mic.pitchFast', 'voice.pitch', PITCH_PRIORITY, pitchTransform),
  makeBinding(source, 'mic.level', 'voice.level', DEFAULT_PRIORITY, defaultTransform),
  makeBinding(source, 'mic.centroid', 'tone.cutoff', DEFAULT_PRIORITY, defaultTransform),
  makeBinding(source, 'mic.breath', 'voice.noise', DEFAULT_PRIORITY, defaultTransform),
  makeBinding(source, 'mic.vibrato', 'voice.vibratoDepth', DEFAULT_PRIORITY, defaultTransform),
  makeBinding(source, 'mic.vibratoRate', 'voice.vibratoRate', DEFAULT_PRIORITY, defaultTransform),
];

/**
 * Привязки действий по умолчанию — тоже профиль «Свист»: нащёкивание и
 * хлопок (канал `mic.hit`) бьют в перкуссию.
 */
const defaultActionBindings = (source: SourceId): readonly ActionBinding[] => [
  makeActionBinding(source, 'mic.hit', 'percussion.hit', HIT_PRIORITY),
];

/**
 * Собрать реестр.
 *
 * Каждый вызов — новая карта: адаптеры и привязки состояние, и править их
 * на месте (сделать «профиль») нельзя, не разрушив общий.
 */
export const createRegistry = (options?: {
  /**
   * Калиброванный диапазон высоты: трекер слышит только его, и шкала оси
   * микрофона совпадает с диапазоном параметра голоса (см. bank.ts).
   */
  readonly pitchRange?: PitchRange;
}): Registry => {
  const range = options?.pitchRange;
  const pitchTune = range === undefined
    ? undefined
    : { ...DEFAULT_PITCH_TUNE, minHz: range.minHz, maxHz: range.maxHz };
  const adapters: readonly InputAdapter[] = [
    createMicAdapter(pitchTune === undefined ? undefined : { pitchTune }),
    createPointerAdapter(),
    createKeysAdapter(),
    createMotionAdapter(),
    createCameraAdapter(),
    createGamepadAdapter(),
    createMidiAdapter(),
    createLightAdapter(),
  ];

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

  // Шкала оси — тоже свойство канала: объявляет её адаптер, а реестр её
  // только раздаёт. Реестр — единственное место, которому положено знать
  // про конкретные адаптеры, поэтому и шкала микрофона приходит оттуда.
  const scales = new Map<string, ChannelScale>();
  for (const capability of capabilities) {
    if (capability.scale) scales.set(capability.channel, capability.scale);
  }

  const axisScale = (channel: string): ChannelScale | undefined => scales.get(channel);

  // Профиль «Свист» — микрофонный (docs/POSTANOVKA.md §15, вопрос 2):
  // новые источники только объявляют каналы, и привязки к ним игрок
  // создаёт сам в редакторе (M3). Привязывать их «по умолчанию» значило
  // бы размывать связь «моё движение → звук».
  const bindings: readonly Binding[] = defaultBindings('mic');
  const actionBindings: readonly ActionBinding[] = defaultActionBindings('mic');

  return { adapters, capabilities, axisRange, axisScale, bindings, actionBindings };
};
