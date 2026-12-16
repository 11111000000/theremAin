/**
 * Банк параметров по умолчанию: полный список того, что приложение умеет
 * менять на лету.
 *
 * Источник — docs/INPUT-BUS.md §4. Здесь только данные: ни логики, ни знаний
 * о том, кто ими крутит.
 *
 * Про диапазон `voice.pitch`
 * --------------------------
 * Диапазон параметра — MIDI-номера, а привязка линейна по MIDI. Поэтому
 * диапазон голоса обязан совпадать с диапазоном детекции микрофона: иначе
 * привязка сдвинет высоту (свист A4 = 440 Гц превратился бы в 440 Гц плюс
 * смещение шкалы) и инструмент нельзя было бы настроить «на слух».
 *
 * Пока единственный источник — микрофон, диапазон голоса следует за
 * диапазоном детекции. Когда появится калибровка и другие входы (M3),
 * диапазон станет свойством инструмента, и здесь появится отдельная
 * величина.
 */

import { hzToMidi } from '~/domain/audio/noteMath';
import { VOICE_PITCH_MAX_HZ, VOICE_PITCH_MIN_HZ } from '~/domain/audio/tune';
import type { PitchRange } from '~/domain/audio/calibration';
import type { ParamBank, ParamSpec } from '~/domain/params/types';

/**
 * Нижняя граница высоты голоса, MIDI.
 *
 * 150 Гц — нижняя граница детекции микрофона по умолчанию (docs/POSTANOVKA.md
 * §8.1): ниже MPM всё равно не отличает тон от шума.
 */
export const VOICE_PITCH_MIN_MIDI = hzToMidi(VOICE_PITCH_MIN_HZ);

/**
 * Верхняя граница высоты голоса, MIDI.
 *
 * 2500 Гц — верхняя граница детекции по умолчанию.
 */
export const VOICE_PITCH_MAX_MIDI = hzToMidi(VOICE_PITCH_MAX_HZ);

/** Нижняя граница виолончели: до C2. */
export const CELLO_PITCH_MIN_MIDI = 36;

/** Верхняя граница виолончели: до A4. */
export const CELLO_PITCH_MAX_MIDI = 69;

/** Спецификация одного параметра — короткая запись, чтобы банк читался. */
const spec = (
  id: string,
  label: string,
  min: number,
  max: number,
  def: number,
  rampMs: number,
  group: ParamSpec['group'],
  unit?: string,
): ParamSpec => ({
  id,
  label,
  min,
  max,
  default: def,
  rampMs,
  group,
  ...(unit === undefined ? {} : { unit }),
});

/** Параметры банка: список в порядке групп. */
export const DEFAULT_PARAM_SPECS: readonly ParamSpec[] = [
  // ── Голос ──────────────────────────────────────────────────────────────
  spec(
    'voice.pitch',
    'Высота голоса',
    CELLO_PITCH_MIN_MIDI,
    CELLO_PITCH_MAX_MIDI,
    (CELLO_PITCH_MIN_MIDI + CELLO_PITCH_MAX_MIDI) / 2,
    15,
    'voice',
    'MIDI',
  ),
  spec('voice.timbre', 'Форма волны', 0, 1, 0.5, 80, 'voice'),
  spec(
    'voice.level',
    'Громкость голоса',
    0,
    1,
    // Нейтраль голоса — тишина, а не полшакала: «нейтраль» — это то, к чему
    // параметр возвращается, когда источник замолчал. Источник (микрофон) молчит
    // значит, и голос должен замолчать; громкость в общей шине задаёт отдельный
    // параметр `mix.voice`.
    0,
    30,
    'voice',
  ),
  spec('voice.vibratoDepth', 'Глубина вибрато', 0, 1, 0, 120, 'voice'),
  spec('voice.vibratoRate', 'Частота вибрато', 0, 12, 5, 200, 'voice', 'Гц'),
  spec('voice.noise', 'Доля шумового слоя', 0, 1, 0, 60, 'voice'),
  // Глайд (портаменто): сколько времени высота едет к новой ноте. Свисту
  // нужен быстрый отклик (15 мс — как у voice.pitch), руке — плавный ход.
  spec('voice.glide', 'Глайд высоты', 0, 0.5, 0.015, 200, 'voice', 'с'),

  // ── Тембр ──────────────────────────────────────────────────────────────
  spec('tone.cutoff', 'Частота среза', 120, 12000, 4000, 40, 'tone', 'Гц'),
  // Резонанс ограничен 8, а не «сколько влезет»: в голосе два каскадных
  // фильтра, и их пики перемножаются — выше начинается хрип клипирования
  // даже на средней громкости.
  spec('tone.resonance', 'Резонанс', 0.5, 8, 0.7, 40, 'tone'),
  spec('tone.drive', 'Насыщение', 1, 12, 1, 80, 'tone'),

  // ── Пространство ───────────────────────────────────────────────────────
  spec('space.pan', 'Панорама', -1, 1, 0, 40, 'space'),
  // Сухой звук по умолчанию: игрок просил мгновенный стоп без «эха».
  // Реверб/задержку можно вернуть пресетом тембра.
  spec('space.reverb', 'Накал', 0, 0.7, 0.06, 120, 'space'),
  spec('space.width', 'Ширина стерео', 0, 1, 0.5, 120, 'space'),
  spec('space.delayTime', 'Время задержки', 0, 0.6, 0.25, 200, 'space', 'с'),
  spec('space.delayFeedback', 'Обратная связь задержки', 0, 0.7, 0.06, 120, 'space'),

  // ── Время ──────────────────────────────────────────────────────────────
  spec('time.tempo', 'Темп', 40, 200, 120, 300, 'time', 'BPM'),
  spec('time.swing', 'Свинг', 0, 0.6, 0, 200, 'time'),
  spec('time.gate', 'Длительность ноты', 0.05, 1, 0.5, 20, 'time'),
  spec('time.attack', 'Атака', 0, 0.5, 0.02, 20, 'time', 'с'),
  spec('time.release', 'Релиз', 0.02, 2, 0.15, 40, 'time', 'с'),

  // ── Микс ───────────────────────────────────────────────────────────────
  spec('mix.voice', 'Уровень голоса', 0, 1, 0.9, 30, 'mix'),
  spec('mix.percussion', 'Уровень перкуссии', 0, 1, 0.7, 30, 'mix'),
  spec('mix.bass', 'Уровень баса', 0, 1, 0.7, 30, 'mix'),
  spec('mix.harmony', 'Уровень гармонии', 0, 1, 0.6, 30, 'mix'),

  // ── Паттерн ────────────────────────────────────────────────────────────
  spec('pattern.density', 'Плотность сетки', 0, 1, 0.5, 100, 'pattern'),
  spec('pattern.length', 'Длина лупа', 1, 8, 2, 0, 'pattern', 'тактов'),
  spec('pattern.probability', 'Вероятность попадания доли', 0, 1, 1, 100, 'pattern'),
];

/**
 * Банк параметров по умолчанию.
 *
 * Новая карта на каждый вызов: банк — это состояние, и править его на месте
 * (сделать «профиль») нельзя, не разрушив общий.
 *
 * `pitchRange` — калиброванный диапазон высоты: тогда параметр голоса
 * получает ровно тот диапазон, который слышит трекер, и привязка остаётся
 * линейной по MIDI. Диапазон детекции, шкала оси и диапазон параметра
 * должны сужаться ВМЕСТЕ, иначе ось и параметр разъедутся.
 */
export const createDefaultParamBank = (options?: {
  readonly pitchRange?: PitchRange;
}): ParamBank => {
  const range = options?.pitchRange;
  if (range === undefined) {
    return new Map(DEFAULT_PARAM_SPECS.map((item) => [item.id, item]));
  }
  const minMidi = hzToMidi(range.minHz);
  const maxMidi = hzToMidi(range.maxHz);
  // Новые объекты спецификации: общие константы трогать нельзя — иначе
  // калибровка одного сеанса изменила бы все следующие.
  const specs = DEFAULT_PARAM_SPECS.map((item) => (item.id === 'voice.pitch'
    ? { ...item, min: minMidi, max: maxMidi, default: (minMidi + maxMidi) / 2 }
    : item));
  return new Map(specs.map((item) => [item.id, item]));
};
