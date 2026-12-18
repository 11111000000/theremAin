/**
 * Лад и прилипание высоты: свист звучит «как у музыканта» (IDEAS §1).
 *
 * Чистые функции: на входе MIDI-нота и настройка лада, на выходе — нота,
 * приведённая к ближайшей ступени лада. Диалектика честно отражена в
 * режиме `free`: прилипание убирает микро-высоту между ступенями, поэтому
 * это РЕЖИМ, а не замена поведения.
 */

/**
 * Лад: `free` — без прилипания (микро-высота и вибрато целиком),
 * `chromatic` — прилипание к каждому полутону (дискретно, но без строя).
 */
export type ScaleKind = 'free' | 'chromatic' | 'pentatonic' | 'major' | 'minor';

/** Настройка лада: тоника — класс ноты, 0 = до (C). */
export type ScaleSetting = {
  readonly kind: ScaleKind;
  readonly tonic: number;
};

/** Ступени ладов от тоники, в полутонах. */
export const SCALES: Readonly<Record<Exclude<ScaleKind, 'free'>, readonly number[]>> = {
  // Хроматика: все ступени — прилипание к ближайшему полутону. Это не
  // «свободно»: микро-высота между полутонами исчезает, нота всегда
  // дискретна.
  chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  // Мажорная пентатоника: не содержит «трудных» полутонов — на ней
  // фальшиво сыграть почти невозможно.
  pentatonic: [0, 2, 4, 7, 9],
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
};

/** Ступени лада от тоники, полные MIDI-классы (0…11). */
const pitchClasses = (setting: ScaleSetting): number[] => {
  const intervals = setting.kind === 'free' ? null : SCALES[setting.kind];
  if (intervals === undefined || intervals === null) return [];
  return intervals.map((interval) => (setting.tonic + interval) % 12);
};

/**
 * Привести ноту к ближайшей ступени лада.
 *
 * Октава сохраняется: ищется ближайший класс по модулю 12, кандидаты
 * смотрятся на октаву выше и ниже (нота у границы). При равных расстояниях
 * берётся нижняя — детерминизм важнее «музыкальности» ничьей.
 * Нечисловая нота возвращается как есть: испорченный кадр не должен
 * превращаться в правдивую ноту.
 */
export const snapMidi = (midi: number, setting: ScaleSetting): number => {
  if (setting.kind === 'free' || !Number.isFinite(midi)) return midi;

  const classes = pitchClasses(setting);
  let best = midi;
  let bestAbs = Number.POSITIVE_INFINITY;
  for (const pitchClass of classes) {
    // Октава кандидата — ближайшая к ноте: одна итерация округлением.
    const candidate = pitchClass + 12 * Math.round((midi - pitchClass) / 12);
    const abs = Math.abs(candidate - midi);
    if (abs < bestAbs || (abs === bestAbs && candidate < best)) {
      bestAbs = abs;
      best = candidate;
    }
  }
  return best;
};

/**
 * Гистерезис прилипания, полутона: на столько надо уйти от ПРЕЖНЕЙ ноты,
 * чтобы прилип переключился. Без него нота у границы двух ступеней
 * мигает: дрожь руки на полсотни центов пере-прилипает туда-сюда.
 */
// 0.4: дрожь руки у границы ступени реже переворачивает ноту,
// решение сменить — всё равно виден ход до середины шага.
export const SNAP_HYSTERESIS_SEMITONES = 0.4;

/**
 * Прилипание с памятью: то же привязывание к ладу, но с мёртвой зоной
 * вокруг ПРЕЖНЕЙ ноты.
 *
 * previous — последняя прилипшая нота (null — памяти нет: первый кадр
 * прилипает без гистерезиса). Свободный режим проходит насквозь:
 * дискретности там нет по определению, и гистерезис бы «залипал».
 */
export const snapMidiStable = (
  midi: number,
  setting: ScaleSetting,
  previous: number | null,
): number => {
  if (setting.kind === 'free' || !Number.isFinite(midi)) return midi;
  if (previous !== null && Number.isFinite(previous)) {
    if (Math.abs(midi - previous) <= SNAP_HYSTERESIS_SEMITONES) return previous;
  }
  return snapMidi(midi, setting);
};
