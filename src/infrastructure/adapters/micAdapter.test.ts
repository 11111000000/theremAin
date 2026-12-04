import { beforeEach, describe, expect, it, vi } from 'vitest';

import { midiScaleFromHz, unitToMidi } from '~/domain/audio/noteMath';
import { DEFAULT_PITCH_TUNE } from '~/domain/audio/pitchTracker';
import type { PitchFrame, LevelFrame } from '~/domain/audio/types';
import type { AdapterContext, InputEvent } from '~/domain/bus/types';
import { createMicAdapter, pitchToUnit } from '~/infrastructure/adapters/micAdapter';
/**
 * Мок захвата: тест сам решает, когда приходит кадр.
 *
 * Захват — единственное место, где живёт браузер, поэтому в тесте адаптера
 * его подменяем: иначе пришлось бы писать микрофон.
 */
const captureMock = vi.hoisted(() => ({
  onLevel: null as ((level: LevelFrame) => void) | null,
  onPitch: null as ((pitch: PitchFrame) => void) | null,
  stop: vi.fn(),
  discard: vi.fn(),
}));

vi.mock('~/infrastructure/audio/capture', () => ({
  startMicCapture: vi.fn(async (options: {
    onLevel: (level: LevelFrame) => void;
    onPitch: (pitch: PitchFrame) => void;
  }) => {
    captureMock.onLevel = options.onLevel;
    captureMock.onPitch = options.onPitch;
    return { stop: captureMock.stop };
  }),
}));

vi.mock('~/infrastructure/audio/micAudioContext', () => ({
  primeMicAudioContext: vi.fn(),
  discardPrimedMicAudioContext: captureMock.discard,
}));

/** Кадр уровня: тихий фон, ударов не даёт. */
const levelFrame = (timestampMs: number): LevelFrame => ({
  rms: 0.01,
  centroidHz: 300,
  highFreqRatio: 0.01,
  timestampMs,
});

/** Кадр высоты: уверенный, в пределах диапазона свиста. */
const pitchFrame = (hz: number, timestampMs: number): PitchFrame => ({
  hz,
  clarity: 0.95,
  rms: 0.1,
  timestampMs,
});

/** Контекст адаптера: события собираются в массив — единственный путь наружу. */
const createContext = (
  events: InputEvent[],
  options: { readonly granted?: boolean; readonly nowMs?: () => number } = {},
): AdapterContext => ({
  nowMs: options.nowMs ?? ((): number => 0),
  emit: (event): void => {
    events.push(event);
  },
  requestPermission: async (): Promise<boolean> => options.granted ?? true,
  log: (): void => {},
});

/** События одного канала. */
const eventsOf = (events: readonly InputEvent[], channel: string): InputEvent[] =>
  events.filter((event) => event.channel === channel);

describe('micAdapter — объявление каналов', () => {
  it('объявляет оси, триггер и ноту', () => {
    const adapter = createMicAdapter();
    const channels = adapter.capabilities.map((c) => c.channel);

    expect(channels).toContain('mic.pitch');
    expect(channels).toContain('mic.level');
    expect(channels).toContain('mic.noise');
    expect(channels).toContain('mic.centroid');
    expect(channels).toContain('mic.breath');
    expect(channels).toContain('mic.vibrato');
    expect(channels).toContain('mic.vibratoRate');
    expect(channels).toContain('mic.hit');
    expect(channels).toContain('mic.note');

    const hit = adapter.capabilities.find((c) => c.channel === 'mic.hit');
    expect(hit?.kind).toBe('trigger');
    const pitch = adapter.capabilities.find((c) => c.channel === 'mic.pitch');
    expect(pitch?.kind).toBe('axis');
  });

  it('идентификатор источника по умолчанию — mic', () => {
    expect(createMicAdapter().id).toBe('mic');
    expect(createMicAdapter({ sourceId: 'mic2' }).id).toBe('mic2');
  });
});

describe('micAdapter — шумомер фона', () => {
  it('фон отдаётся осью mic.noise: сначала без уверенности, потом с оценкой', async () => {
    const events: InputEvent[] = [];
    const adapter = createMicAdapter();
    await adapter.start(createContext(events));

    // Один кадр: фон комнаты ещё не оценён — уверенность 0, а не ноль шкалы.
    captureMock.onLevel?.(levelFrame(0));
    const first = eventsOf(events, 'mic.noise')[0];
    expect(first).toMatchObject({ channel: 'mic.noise', confidence: 0 });

    // Много тихих кадров: оценка фона появляется.
    for (let i = 1; i <= 40; i += 1) {
      captureMock.onLevel?.(levelFrame(i * 20));
    }
    const noise = eventsOf(events, 'mic.noise');
    expect(noise.length).toBeGreaterThan(1);
    const last = noise[noise.length - 1];
    expect(last).toMatchObject({ channel: 'mic.noise', confidence: 1 });
  });
});

describe('micAdapter — шкала высоты', () => {
  it('нижняя граница диапазона даёт ноль, верхняя — единицу', () => {
    const lowest = 69 + 12 * Math.log2(DEFAULT_PITCH_TUNE.minHz / 440);
    const highest = 69 + 12 * Math.log2(DEFAULT_PITCH_TUNE.maxHz / 440);

    expect(pitchToUnit(lowest, DEFAULT_PITCH_TUNE)).toBeCloseTo(0, 6);
    expect(pitchToUnit(highest, DEFAULT_PITCH_TUNE)).toBeCloseTo(1, 6);
  });

  it('середина диапазона даёт половину шкалы', () => {
    const lowest = 69 + 12 * Math.log2(DEFAULT_PITCH_TUNE.minHz / 440);
    const highest = 69 + 12 * Math.log2(DEFAULT_PITCH_TUNE.maxHz / 440);
    const middle = (lowest + highest) / 2;

    expect(pitchToUnit(middle, DEFAULT_PITCH_TUNE)).toBeCloseTo(0.5, 6);
  });

  it('значения вне диапазона обрезаются', () => {
    expect(pitchToUnit(0, DEFAULT_PITCH_TUNE)).toBe(0);
    expect(pitchToUnit(127, DEFAULT_PITCH_TUNE)).toBe(1);
  });

  it('вырожденный диапазон не даёт NaN', () => {
    const broken = { ...DEFAULT_PITCH_TUNE, minHz: 1000, maxHz: 1000 };
    expect(pitchToUnit(60, broken)).toBe(0);
  });

  it('обратный перевод шкалы даёт ту же MIDI-ноту', () => {
    const scale = midiScaleFromHz(DEFAULT_PITCH_TUNE.minHz, DEFAULT_PITCH_TUNE.maxHz);

    for (const midi of [55, 60, 69, 81, 95]) {
      const unit = pitchToUnit(midi, DEFAULT_PITCH_TUNE);
      expect(unitToMidi(unit, scale.min, scale.max)).toBeCloseTo(midi, 9);
    }
  });

  it('канал высоты объявляет свою шкалу в MIDI', () => {
    const adapter = createMicAdapter();
    const pitch = adapter.capabilities.find((c) => c.channel === 'mic.pitch');

    expect(pitch?.scale?.kind).toBe('midi');
    expect(pitch?.scale?.min).toBeCloseTo(69 + 12 * Math.log2(DEFAULT_PITCH_TUNE.minHz / 440), 9);
    expect(pitch?.scale?.max).toBeCloseTo(69 + 12 * Math.log2(DEFAULT_PITCH_TUNE.maxHz / 440), 9);
  });
});

describe('micAdapter — ноты доходят до шины', () => {
  beforeEach(() => {
    captureMock.onLevel = null;
    captureMock.onPitch = null;
    captureMock.stop.mockClear();
    captureMock.discard.mockClear();
  });

  it('готовая нота приходит событием kind: note на канале mic.note', async () => {
    const events: InputEvent[] = [];
    const adapter = createMicAdapter();
    await adapter.start(createContext(events));

    captureMock.onLevel?.(levelFrame(0));
    captureMock.onPitch?.(pitchFrame(440, 0));
    captureMock.onLevel?.(levelFrame(200));
    captureMock.onPitch?.(pitchFrame(880, 200));

    const notes = eventsOf(events, 'mic.note');
    expect(notes).toHaveLength(1);
    const note = notes[0];
    if (note === undefined || note.kind !== 'note') throw new Error('ожидалась нота');
    expect(note.kind).toBe('note');
    expect(note.source).toBe('mic');
    expect(note.midi).toBe(69);
    expect(note.startMs).toBe(0);
    expect(note.durationMs).toBe(200);
    // Момент окончания — конец ноты, а не её начало.
    expect(note.tsMs).toBe(200);
  });

  it('stop() отдаёт последнюю ноту, а не молчит', async () => {
    const events: InputEvent[] = [];
    const adapter = createMicAdapter();
    await adapter.start(createContext(events, { nowMs: (): number => 500 }));

    captureMock.onLevel?.(levelFrame(0));
    captureMock.onPitch?.(pitchFrame(440, 0));
    expect(eventsOf(events, 'mic.note')).toHaveLength(0);

    adapter.stop();

    const notes = eventsOf(events, 'mic.note');
    expect(notes).toHaveLength(1);
    const note = notes[0];
    if (note === undefined || note.kind !== 'note') throw new Error('ожидалась нота');
    expect(note.midi).toBe(69);
    expect(note.startMs).toBe(0);
    expect(note.durationMs).toBe(500);
  });

  it('после stop() поздний кадр не доходит до шины', async () => {
    const events: InputEvent[] = [];
    const adapter = createMicAdapter();
    await adapter.start(createContext(events));

    captureMock.onLevel?.(levelFrame(0));
    captureMock.onPitch?.(pitchFrame(440, 0));
    const before = events.length;

    adapter.stop();
    // Кадр, пришедший после остановки, — уже не наш.
    captureMock.onLevel?.(levelFrame(300));
    captureMock.onPitch?.(pitchFrame(880, 300));

    expect(events.length).toBe(before);
  });
});

describe('micAdapter — потеря высоты', () => {
  beforeEach(() => {
    captureMock.onLevel = null;
    captureMock.onPitch = null;
    captureMock.stop.mockClear();
    captureMock.discard.mockClear();
  });

  it('отклонённый кадр приходит как «высоты нет» (уверенность 0)', async () => {
    const events: InputEvent[] = [];
    const adapter = createMicAdapter();
    await adapter.start(createContext(events));

    // Кадр без частоты: трекер его отверг.
    captureMock.onLevel?.(levelFrame(0));
    captureMock.onPitch?.({ ...pitchFrame(440, 0), hz: null });

    const pitch = eventsOf(events, 'mic.pitch');
    expect(pitch).toHaveLength(1);
    const event = pitch[0];
    if (event === undefined || event.kind !== 'axis') throw new Error('ожидалась ось высоты');
    expect(event.confidence).toBe(0);
  });

  it('кадра высоты вообще нет — адаптер тоже сообщает, что высоты нет', async () => {
    const events: InputEvent[] = [];
    const adapter = createMicAdapter();
    await adapter.start(createContext(events));

    captureMock.onLevel?.(levelFrame(120));
    captureMock.onPitch?.({ hz: null, clarity: 0, rms: 0, timestampMs: 120 });

    const pitch = eventsOf(events, 'mic.pitch');
    expect(pitch).toHaveLength(1);
    const event = pitch[0];
    if (event === undefined || event.kind !== 'axis') throw new Error('ожидалась ось высоты');
    expect(event.confidence).toBe(0);
    expect(event.tsMs).toBe(120);
  });

  it('после потери высоты индикатор сбрасывается, а не застывает', async () => {
    const events: InputEvent[] = [];
    const adapter = createMicAdapter();
    await adapter.start(createContext(events));

    captureMock.onLevel?.(levelFrame(0));
    captureMock.onPitch?.(pitchFrame(440, 0));
    captureMock.onLevel?.(levelFrame(100));
    captureMock.onPitch?.({ ...pitchFrame(440, 100), hz: null });

    const pitch = eventsOf(events, 'mic.pitch');
    const last = pitch[pitch.length - 1];
    if (last === undefined || last.kind !== 'axis') throw new Error('ожидалась ось высоты');
    expect(last.confidence).toBe(0);
  });
});

describe('micAdapter — разрешение и остановка', () => {
  beforeEach(() => {
    captureMock.onLevel = null;
    captureMock.onPitch = null;
    captureMock.stop.mockClear();
    captureMock.discard.mockClear();
  });

  it('отказ в разрешении не оставляет живой AudioContext', async () => {
    const events: InputEvent[] = [];
    const adapter = createMicAdapter();
    await adapter.start(createContext(events, { granted: false }));

    expect(captureMock.discard).toHaveBeenCalled();
    expect(events).toHaveLength(0);
  });

  it('событие уходит на шину ровно один раз', async () => {
    const events: InputEvent[] = [];
    const adapter = createMicAdapter();
    await adapter.start(createContext(events));

    captureMock.onLevel?.(levelFrame(0));
    captureMock.onPitch?.(pitchFrame(440, 0));
    captureMock.onLevel?.(levelFrame(100));
    captureMock.onPitch?.(pitchFrame(440, 100));

    // Два кадра — два события уровня, а не четыре: второй путь доставки
    // (подписка на события адаптера) убран намеренно.
    expect(eventsOf(events, 'mic.level')).toHaveLength(2);
  });
});

describe('micAdapter — вибрато', () => {
  beforeEach(() => {
    captureMock.onLevel = null;
    captureMock.onPitch = null;
    captureMock.stop.mockClear();
    captureMock.discard.mockClear();
  });

  it('mic.vibrato и mic.vibratoRate отдаются при колебаниях высоты', async () => {
    const events: InputEvent[] = [];
    const adapter = createMicAdapter();
    await adapter.start(createContext(events));

    // Синус 5 Гц амплитудой 0.3 MIDI (≈30 центов) на протяжении секунды.
    for (let i = 0; i <= 50; i += 1) {
      const atMs = i * 20;
      const midi = 69 + 0.3 * Math.sin((2 * Math.PI * 5 * atMs) / 1000);
      const hz = 440 * 2 ** ((midi - 69) / 12);
      captureMock.onLevel?.(levelFrame(atMs));
      captureMock.onPitch?.(pitchFrame(hz, atMs));
    }

    const depth = eventsOf(events, 'mic.vibrato');
    const rate = eventsOf(events, 'mic.vibratoRate');
    expect(depth.length).toBeGreaterThan(0);
    expect(rate.length).toBeGreaterThan(0);

    const lastDepth = depth[depth.length - 1];
    const lastRate = rate[rate.length - 1];
    if (lastDepth === undefined || lastDepth.kind !== 'axis') throw new Error('ожидалась ось глубины');
    if (lastRate === undefined || lastRate.kind !== 'axis') throw new Error('ожидалась ось частоты');

    // Амплитуда 0.3 MIDI = ±30 центов; разброс синуса = 30·0.707 ≈ 21.2
    // цента, а шкала оси — 100 центов на единицу. Проверка не «больше нуля»:
    // она ловит и сломанную шкалу, и измерение по сглаженной высоте.
    expect(lastDepth.value).toBeGreaterThan(0.19);
    expect(lastDepth.value).toBeLessThan(0.23);
    // Частота 5 Гц при шкале 0…12 Гц.
    expect(lastRate.value).toBeGreaterThan(4.8 / 12);
    expect(lastRate.value).toBeLessThan(5.2 / 12);
  });

  it('ровный тон даёт нулевую глубину вибрато', async () => {
    const events: InputEvent[] = [];
    const adapter = createMicAdapter();
    await adapter.start(createContext(events));

    for (let i = 0; i <= 50; i += 1) {
      const atMs = i * 20;
      captureMock.onLevel?.(levelFrame(atMs));
      captureMock.onPitch?.(pitchFrame(440, atMs));
    }

    const depth = eventsOf(events, 'mic.vibrato');
    const last = depth[depth.length - 1];
    if (last === undefined || last.kind !== 'axis') throw new Error('ожидалась ось глубины');
    expect(last.value).toBe(0);
  });
});

describe('micAdapter — быстрая высота', () => {
  beforeEach(() => {
    captureMock.onLevel = null;
    captureMock.onPitch = null;
    captureMock.stop.mockClear();
    captureMock.discard.mockClear();
  });

  it('канал объявлен отдельной осью рядом с обычной высотой', () => {
    const adapter = createMicAdapter();
    const channels = adapter.capabilities.map((c) => c.channel);

    expect(channels).toContain('mic.pitchFast');
    expect(channels.indexOf('mic.pitchFast')).toBe(channels.indexOf('mic.pitch') + 1);

    const fast = adapter.capabilities.find((c) => c.channel === 'mic.pitchFast');
    expect(fast?.kind).toBe('axis');
    expect(fast?.range).toEqual({ min: 0, max: 1 });
    expect(fast?.label).toBe('Высота звука (быстро)');
  });

  it('в лад: нота вне ступеней прилипает к ближайшей (B4 → C5 до-пентатоники)', async () => {
    const events: InputEvent[] = [];
    const adapter = createMicAdapter({
      scaleHolder: { get: () => ({ kind: 'pentatonic', tonic: 0 }) },
    });
    await adapter.start(createContext(events));

    captureMock.onLevel?.(levelFrame(120));
    captureMock.onPitch?.(pitchFrame(493.88, 120)); // си B4 = MIDI 71

    const fast = eventsOf(events, 'mic.pitchFast');
    const event = fast[0];
    if (event === undefined || event.kind !== 'axis') throw new Error('ожидалась ось высоты');
    // Си вне до-пентатоники — прилипает к до C5 (72).
    expect(event.value).toBeCloseTo(pitchToUnit(72, DEFAULT_PITCH_TUNE), 5);
  });

  it('высота приходит событием по каналу mic.pitchFast', async () => {
    const events: InputEvent[] = [];
    const adapter = createMicAdapter();
    await adapter.start(createContext(events));

    captureMock.onLevel?.(levelFrame(120));
    captureMock.onPitch?.(pitchFrame(440, 120));

    const fast = eventsOf(events, 'mic.pitchFast');
    expect(fast).toHaveLength(1);
    const event = fast[0];
    if (event === undefined || event.kind !== 'axis') throw new Error('ожидалась ось высоты');
    expect(event.source).toBe('mic');
    expect(event.tsMs).toBe(120);
    // Уверенность детектора — та же, что у обычной высоты.
    expect(event.confidence).toBe(0.95);
    // Значение — та же шкала, что у сглаженной высоты.
    expect(event.value).toBeCloseTo(pitchToUnit(69, DEFAULT_PITCH_TUNE), 6);
  });

  it('без сигнала быстрой высоты нет: молчание — это «не знаю», а не ноль', async () => {
    const events: InputEvent[] = [];
    const adapter = createMicAdapter();
    await adapter.start(createContext(events));

    captureMock.onLevel?.(levelFrame(0));
    captureMock.onPitch?.({ ...pitchFrame(440, 0), hz: null });

    expect(eventsOf(events, 'mic.pitchFast')).toHaveLength(0);
  });
});


describe('micAdapter — отбраковка звуков приложения', () => {
  it('звук, отмеченный приложением, не доходит до шины как удар', async () => {
    const events: InputEvent[] = [];
    const adapter = createMicAdapter();
    await adapter.start(createContext(events));

    // Тихий кадр, потом резкий всплеск — так выглядит наш собственный барабан.
    adapter.markSelfSound?.({ atMs: 100, centroidHz: 600, broadband: true });
    captureMock.onLevel?.(levelFrame(0));
    captureMock.onLevel?.({ rms: 0.5, centroidHz: 300, highFreqRatio: 0.01, timestampMs: 100 });

    expect(eventsOf(events, 'mic.hit')).toHaveLength(0);
  });

  it('удар человека рядом с отметкой — всё равно отбраковывается', async () => {
    const events: InputEvent[] = [];
    const adapter = createMicAdapter();
    await adapter.start(createContext(events));

    // Отметка на 100 мс, а всплеск приходит в 110 мс: окно ±25 мс — это
    // наш звук, а не человек.
    adapter.markSelfSound?.({ atMs: 100, centroidHz: 600, broadband: true });
    captureMock.onLevel?.(levelFrame(0));
    captureMock.onLevel?.({ rms: 0.5, centroidHz: 300, highFreqRatio: 0.01, timestampMs: 110 });

    expect(eventsOf(events, 'mic.hit')).toHaveLength(0);
  });

  it('удар человека после окна — обычный удар', async () => {
    const events: InputEvent[] = [];
    const adapter = createMicAdapter();
    await adapter.start(createContext(events));

    adapter.markSelfSound?.({ atMs: 100, centroidHz: 600, broadband: true });
    captureMock.onLevel?.(levelFrame(0));
    captureMock.onLevel?.({ rms: 0.5, centroidHz: 300, highFreqRatio: 0.01, timestampMs: 300 });

    expect(eventsOf(events, 'mic.hit')).toHaveLength(1);
  });
});
