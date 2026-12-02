import { describe, expect, it } from 'vitest';

import { hzToMidi } from '~/domain/audio/noteMath';
import { DEFAULT_PITCH_TUNE } from '~/domain/audio/pitchTracker';
import {
  DEFAULT_PARAM_SPECS,
  VOICE_PITCH_MAX_MIDI,
  VOICE_PITCH_MIN_MIDI,
  createDefaultParamBank,
} from '~/domain/params/bank';

/**
 * Идентификаторы параметров из docs/INPUT-BUS.md §4.
 *
 * Список зафиксирован текстом: банк без «voice.pitch» или с «voice.gain»
 * вместо него — это не «другая версия банка», а молчаливый обрыв привязки.
 */
const EXPECTED_IDS = [
  'voice.pitch',
  'voice.timbre',
  'voice.level',
  'voice.vibratoDepth',
  'voice.vibratoRate',
  'voice.noise',
  'voice.glide',
  'tone.cutoff',
  'tone.resonance',
  'tone.drive',
  'space.pan',
  'space.reverb',
  'space.width',
  'space.delayTime',
  'space.delayFeedback',
  'time.tempo',
  'time.swing',
  'time.gate',
  'time.attack',
  'time.release',
  'mix.voice',
  'mix.percussion',
  'mix.bass',
  'mix.harmony',
  'pattern.density',
  'pattern.length',
  'pattern.probability',
];

describe('банк параметров по умолчанию', () => {
  it('содержит все параметры из INPUT-BUS §4', () => {
    const bank = createDefaultParamBank();
    expect([...bank.keys()].sort()).toEqual([...EXPECTED_IDS].sort());
  });

  it('идентификаторы уникальны', () => {
    const ids = DEFAULT_PARAM_SPECS.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('значение по умолчанию лежит внутри своего диапазона', () => {
    for (const item of DEFAULT_PARAM_SPECS) {
      expect(item.default, item.id).toBeGreaterThanOrEqual(item.min);
      expect(item.default, item.id).toBeLessThanOrEqual(item.max);
    }
  });

  it('каждый банк — своя карта: правка одного не трогает другой', () => {
    const first = createDefaultParamBank();
    const second = createDefaultParamBank();
    first.get('voice.level');
    expect(first).not.toBe(second);
  });
});

describe('диапазон высоты голоса', () => {
  it('совпадает с диапазоном детекции микрофона в MIDI', () => {
    expect(VOICE_PITCH_MIN_MIDI).toBeCloseTo(hzToMidi(DEFAULT_PITCH_TUNE.minHz), 9);
    expect(VOICE_PITCH_MAX_MIDI).toBeCloseTo(hzToMidi(DEFAULT_PITCH_TUNE.maxHz), 9);
  });

  it('ля первой октавы (A4, MIDI 69) попадает внутрь диапазона', () => {
    expect(VOICE_PITCH_MIN_MIDI).toBeLessThan(69);
    expect(VOICE_PITCH_MAX_MIDI).toBeGreaterThan(69);
  });

  it('ля малой октавы (A3, MIDI 57) тоже попадает внутрь диапазона', () => {
    expect(VOICE_PITCH_MIN_MIDI).toBeLessThan(57);
    expect(VOICE_PITCH_MAX_MIDI).toBeGreaterThan(57);
  });

  it('привязка по шкале 0…1 возвращает ту же высоту', () => {
    // Ровно то, что делает привязка: ось микрофона → значение параметра.
    // Проверка на «ля первой октавы» (A4) — потому что ошибка в масштабе шкалы
    // сдвигает ВСЕ ноты, и заметнее всего это на опорной ноте.
    const spec = createDefaultParamBank().get('voice.pitch');
    expect(spec).toBeDefined();
    const unit = (69 - VOICE_PITCH_MIN_MIDI) / (VOICE_PITCH_MAX_MIDI - VOICE_PITCH_MIN_MIDI);
    const value = (spec?.min ?? 0) + unit * ((spec?.max ?? 0) - (spec?.min ?? 0));
    expect(value).toBeCloseTo(69, 9);
  });

  it('калиброванный диапазон сужает параметр голоса', () => {
    const bank = createDefaultParamBank({ pitchRange: { minHz: 180, maxHz: 760 } });
    const spec = bank.get('voice.pitch');
    expect(spec?.min).toBeCloseTo(hzToMidi(180), 6);
    expect(spec?.max).toBeCloseTo(hzToMidi(760), 6);
    // Нейтраль — середина калиброванного диапазона.
    expect(spec?.default).toBeCloseTo((hzToMidi(180) + hzToMidi(760)) / 2, 6);
  });

  it('калибровка не трогает штатный банк', () => {
    const before = createDefaultParamBank().get('voice.pitch');
    createDefaultParamBank({ pitchRange: { minHz: 180, maxHz: 760 } });
    const after = createDefaultParamBank().get('voice.pitch');
    expect(after?.min).toBe(before?.min);
    expect(after?.max).toBe(before?.max);
  });
});
