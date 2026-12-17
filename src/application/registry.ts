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
/**
 * Окно высоты термена, MIDI: D3…A4 (19 полутонов).
 *
 * Одной рукой: вертикаль в рабочей зоне (0.25…0.75 кадра) — весь ход
 * окна, ступень на ~1 см движения. Лад прилипает к ступеням внутри окна
 * (дискретно) или свободно — решает переключатель лада.
 */
const PITCH_SPAN = { min: 52, max: 69 } as const;

// ИНВЕРСИЯ: рука НИЖЕ — нота ВЫШЕ (позиция на грифе виолончели).
const invertedPitchTransform: Transform = {
  invert: true,
  curve: 'linear',
  deadzone: 0,
  gain: 1,
  clamp: true,
  span: { ...PITCH_SPAN },
};

/**
 * Трансформация сжатия: раскрытая ладонь — тишина, кулак — громко.
 *
 * Инверсия живёт здесь, в привязке: адаптер отдаёт физическую раскрытость
 * ладони (1 — раскрыта), а «кулак = громче» — закон инструмента, а не
 * свойство камеры. Кривая экспоненциальная ПОСЛЕ инверсии: слабое сжатие
 * звучит мягко и тихо, решимость слышна ближе к кулаку — это и есть
 * «сила игры» (просьба игрока: плавный фейд, а не прямая линия).
 * Мёртвая зона 2% отсекает дрожь трекинга у раскрытой ладони.
 */
const squeezeTransform: Transform = {
  invert: true,
  curve: 'exp',
  deadzone: 0.02,
  gain: 1,
  clamp: true,
};

/**
 * Яркость от того же сжатия: сильнее сжал — громче И ярче (давление
 * смычка) — и по той же кривой силы игры: мягкая рука звучит тихо и
 * темно. Отдельная привязка с тем же каналом: у параметров разные
 * приоритеты и усиление. Инверсия обязательна, иначе неподвижный кулак
 * звучал бы громко, но сквозь самый тёмный фильтр — «самый громкий звук»
 * не прозвучал бы.
 */
const squeezeBrightTransform: Transform = {
  invert: true,
  curve: 'exp',
  deadzone: 0.02,
  gain: 0.55,
  clamp: true,
};

/**
 * Скорость смычка добавляется к громкости (режим «сложить», INPUT-BUS
 * §8.2): сжатие — сила игры, движение — её движение. Канал сам обнуляется
 * в покое и на раскрытой ладони, поэтому добавка не звучит «сама по
 * себе». Усиление < 1: движение подпитывает, а не перекрывает сжатие.
 */
const bowSpeedTransform: Transform = {
  invert: false,
  curve: 'linear',
  deadzone: 0.02,
  gain: 0.6,
  clamp: true,
};

/**
 * Глубина вибрато — «тонко»: дрожь руки не должна тряси́ть ноту на
 * полтона. Полная шкала вибрато (100 центов) достигается только при
 * сильной дрожи обеих рук: левая ведёт (0.7), правая подливаёт (0.4),
 * сумма в движке клипится единицей.
 */
const leftVibratoDepthTransform: Transform = {
  invert: false,
  curve: 'linear',
  deadzone: 0,
  gain: 0.7,
  clamp: true,
};

const rightVibratoDepthTransform: Transform = {
  invert: false,
  curve: 'linear',
  deadzone: 0,
  gain: 0.4,
  clamp: true,
};

const rateTransform: Transform = {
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
  enabled = true,
): ActionBinding => ({
  id: `${source}.${channel}=>${action}`,
  source,
  channel,
  action,
  enabled,
  priority,
});

/**
 * Привязки виолончели:
 *  - ЛЕВАЯ рука вверх/вниз (left.height) — высота: рука ниже = нота выше
 *    (позиция на грифе виолончели);
 *  - ПРАВАЯ рука — сила игры: сжатие (right.openness) — основа громкости
 *    и яркости (кулак = громко и ярко, ладонь = тишина), скорость
 *    (right.bowSpeed) добавляется к громкости сверху;
 *  - дрожь обеих рук (vibratoDepth) — тонкое вибрато, частота задаёт
 *    левая (правая — запасная, ниже приоритетом).
 */
const celloBindings = (): readonly Binding[] => [
  makeBinding('camera', 'left.height', 'voice.pitch', HAND_PRIORITY, invertedPitchTransform),
  makeBinding('camera', 'right.openness', 'voice.level', HAND_PRIORITY, squeezeTransform),
  makeBinding('camera', 'right.bowSpeed', 'voice.level', HAND_PRIORITY, bowSpeedTransform),
  makeBinding('camera', 'right.openness', 'tone.cutoff', DEFAULT_PRIORITY, squeezeBrightTransform),
  makeBinding('camera', 'left.vibratoDepth', 'voice.vibratoDepth', HAND_PRIORITY, leftVibratoDepthTransform),
  makeBinding('camera', 'right.vibratoDepth', 'voice.vibratoDepth', HAND_PRIORITY, rightVibratoDepthTransform),
  makeBinding('camera', 'left.vibratoRate', 'voice.vibratoRate', HAND_PRIORITY, rateTransform),
  makeBinding('camera', 'right.vibratoRate', 'voice.vibratoRate', DEFAULT_PRIORITY, rateTransform),
];

/**
 * Собрать реестр.
 *
 * Каждый вызов — новая карта: адаптеры и привязки состояние, и править их
 * на месте (сделать «профиль») нельзя, не разрушив общий.
 */
export const createRegistry = (): Registry => {
  // Виолончель: единственный источник — камера. Руки и есть инструмент.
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

  // Профиль по умолчанию — виолончель: левая рука ведёт высоту, правая — сжатие (громкость).
  const bindings: readonly Binding[] = celloBindings();
  const actionBindings: readonly ActionBinding[] = [
    makeActionBinding('camera', 'right.pinch', 'percussion.hit', HIT_PRIORITY, false),
  ];

  return { adapters, capabilities, axisRange, axisScale, bindings, actionBindings };
};
