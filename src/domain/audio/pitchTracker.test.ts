import { describe, expect, it } from 'vitest';

import {
  DEFAULT_PITCH_TUNE,
  closePitchNote,
  feedPitchFrame,
  initialPitchTrackerState,
} from '~/domain/audio/pitchTracker';
import type { PitchFrame, TrackedNote } from '~/domain/audio/types';

const pitched = (
  hz: number,
  atMs: number,
  extra: { readonly clarity?: number; readonly rms?: number } = {},
): PitchFrame => ({
  hz,
  clarity: extra.clarity ?? 0.95,
  rms: extra.rms ?? 0.2,
  timestampMs: atMs,
});

const silenced = (atMs: number): PitchFrame => ({
  hz: null,
  clarity: 0,
  rms: 0.001,
  timestampMs: atMs,
});

/** Прогоняет кадры и собирает отданные ноты. */
const run = (frames: readonly PitchFrame[]) => {
  let state = initialPitchTrackerState();
  const notes: TrackedNote[] = [];
  for (const frame of frames) {
    const update = feedPitchFrame(frame, state);
    state = update.state;
    if (update.note !== null) notes.push(update.note);
  }
  return { state, notes };
};

describe('feedPitchFrame — отбраковка кадров', () => {
  it('кадр без частоты не даёт высоты и не открывает ноту', () => {
    const update = feedPitchFrame(silenced(0), initialPitchTrackerState());

    expect(update.smoothedMidi).toBeNull();
    expect(update.note).toBeNull();
    expect(update.state.open).toBeNull();
  });

  it('тишина по RMS отвергает кадр даже с хорошей частотой', () => {
    const update = feedPitchFrame(
      pitched(440, 0, { rms: DEFAULT_PITCH_TUNE.silenceGate - 0.001 }),
      initialPitchTrackerState(),
    );

    expect(update.smoothedMidi).toBeNull();
    expect(update.state.open).toBeNull();
  });

  it('низкая clarity отвергает кадр', () => {
    const update = feedPitchFrame(
      pitched(440, 0, { clarity: DEFAULT_PITCH_TUNE.clarityGate - 0.01 }),
      initialPitchTrackerState(),
    );

    expect(update.smoothedMidi).toBeNull();
    expect(update.state.open).toBeNull();
  });

  it('принимает кадр ровно на порогах silenceGate и clarityGate', () => {
    const update = feedPitchFrame(
      pitched(440, 0, { rms: DEFAULT_PITCH_TUNE.silenceGate, clarity: DEFAULT_PITCH_TUNE.clarityGate }),
      initialPitchTrackerState(),
    );

    expect(update.smoothedMidi).toBeCloseTo(69, 6);
    expect(update.state.open).not.toBeNull();
  });

  it('отвергает частоту вне диапазона и принимает его границы', () => {
    const state = initialPitchTrackerState();

    // Десять герц — это 116 центов внизу и 6.9 цента вверху: заведомо
    // за пределами допуска в 5 центов, который есть у ворот.
    expect(feedPitchFrame(pitched(DEFAULT_PITCH_TUNE.minHz - 10, 0), state).smoothedMidi).toBeNull();
    expect(feedPitchFrame(pitched(DEFAULT_PITCH_TUNE.maxHz + 10, 0), state).smoothedMidi).toBeNull();
    expect(feedPitchFrame(pitched(DEFAULT_PITCH_TUNE.minHz, 0), state).smoothedMidi).not.toBeNull();
    expect(feedPitchFrame(pitched(DEFAULT_PITCH_TUNE.maxHz, 0), state).smoothedMidi).not.toBeNull();
  });

  it('принимает свист на самой границе, даже если детектор чуть ниже неё', () => {
    const state = initialPitchTrackerState();

    // Детектор на 150 Гц меряет 149.9993 Гц: на доли цента ниже ворот.
    // Без допуска кадр отвергался, и индикатор мигал между нотой и
    // прочерком — высота есть, а показание то появляется, то нет.
    expect(feedPitchFrame(pitched(DEFAULT_PITCH_TUNE.minHz - 0.01, 0), state).smoothedMidi).not.toBeNull();
    expect(feedPitchFrame(pitched(DEFAULT_PITCH_TUNE.maxHz + 0.01, 0), state).smoothedMidi).not.toBeNull();
  });
});

describe('feedPitchFrame — сегментация нот', () => {
  it('собирает стабильную ноту длиннее minNoteMs', () => {
    let state = initialPitchTrackerState();
    for (const atMs of [0, 40, 80, 120, 160]) {
      state = feedPitchFrame(pitched(440, atMs), state).state;
    }
    // Сигнал пропал: нота ждёт решения о склейке.
    state = feedPitchFrame(silenced(200), state).state;
    state = closePitchNote(state, 200);
    const update = feedPitchFrame(silenced(240), state);

    expect(update.note).not.toBeNull();
    expect(update.note?.midi).toBe(69);
    expect(update.note?.cents).toBeCloseTo(0, 6);
    expect(update.note?.startMs).toBe(0);
    expect(update.note?.durationMs).toBe(160);
    expect(update.note?.vibratoCents).toBeCloseTo(0, 6);
  });

  it('не отдаёт ноту короче minNoteMs', () => {
    let state = initialPitchTrackerState();
    state = feedPitchFrame(pitched(440, 0), state).state;
    state = feedPitchFrame(silenced(40), state).state;
    state = closePitchNote(state, 40);
    const update = feedPitchFrame(silenced(80), state);

    expect(update.note).toBeNull();
  });

  it('склеивает ноту при провале сигнала в пределах noteMergeWindowMs', () => {
    let state = initialPitchTrackerState();
    for (const atMs of [0, 50, 100]) {
      state = feedPitchFrame(pitched(440, atMs), state).state;
    }
    state = feedPitchFrame(silenced(150), state).state;
    // Провал ровно в окно склейки — нота продолжается, а не начинается заново.
    state = feedPitchFrame(pitched(440, 200), state).state;
    state = feedPitchFrame(silenced(250), state).state;
    state = closePitchNote(state, 250);
    const update = feedPitchFrame(silenced(300), state);

    expect(update.note).not.toBeNull();
    expect(update.note?.startMs).toBe(0);
    expect(update.note?.durationMs).toBe(200);
  });

  it('разрывает ноту при провале длиннее noteMergeWindowMs', () => {
    const { state, notes } = run([
      pitched(440, 0),
      pitched(440, 50),
      pitched(440, 100),
      silenced(150),
      pitched(440, 400),
      pitched(440, 450),
      pitched(440, 500),
      silenced(550),
    ]);
    const closed = closePitchNote(state, 550);
    const update = feedPitchFrame(silenced(600), closed);

    expect(notes).toHaveLength(1);
    expect(notes[0]?.startMs).toBe(0);
    expect(notes[0]?.durationMs).toBe(100);
    expect(update.note).not.toBeNull();
    expect(update.note?.startMs).toBe(400);
    expect(update.note?.durationMs).toBe(100);
  });

  it('колебания высоты видны в vibratoCents', () => {
    let state = initialPitchTrackerState();
    const hzPattern = [440, 440, 440, 460, 460, 460, 440, 440, 440];
    hzPattern.forEach((hz, index) => {
      state = feedPitchFrame(pitched(hz, index * 40), state).state;
    });
    state = feedPitchFrame(silenced(400), state).state;
    state = closePitchNote(state, 400);
    const update = feedPitchFrame(silenced(440), state);

    expect(update.note).not.toBeNull();
    expect(update.note?.midi).toBe(69);
    // 440 Гц и 460 Гц — это 77 центов друг от друга; разброс по ноте (σ)
    // переваливает за 30 центов, то есть по контракту ноты это вибрато.
    expect(update.note?.vibratoCents).toBeGreaterThan(30);
    expect(update.note?.vibratoCents).toBeLessThan(DEFAULT_PITCH_TUNE.noteVarianceCents);
  });

  it('скачок высоты закрывает ноту чисто: центы и вибрато не загрязняются', () => {
    // Ровный A4, потом скачок на полутон вверх (466.16 Гц = +100 центов).
    // Скачок за пределами допуска (80 центов) — это новая нота, а не модуляция:
    // иначе старая нота закрылась бы с «+44 центами» и «вибрато 50 центов».
    const frames = [
      ...[0, 40, 80, 120, 160].map((atMs) => pitched(440, atMs)),
      ...[200, 240, 280, 320, 360].map((atMs) => pitched(466.1637615, atMs)),
    ];
    const { state, notes } = run(frames);

    expect(notes).toHaveLength(1);
    expect(notes[0]?.midi).toBe(69);
    expect(notes[0]?.cents).toBeCloseTo(0, 6);
    expect(notes[0]?.vibratoCents).toBeCloseTo(0, 6);
    expect(notes[0]?.durationMs).toBe(200);
    // Новая нота открылась уже на новой высоте.
    expect(state.open?.refMidi).toBe(70);
  });

  it('скачок на октаву не выглядит как вибрато', () => {
    // Ошибка детектора на октаву отсекается порогом в 600 центов: выброс не
    // должен ни разорвать ноту, ни попасть в разброс центов.
    const frames = [
      ...[0, 40, 80, 120, 160].map((atMs) => pitched(440, atMs)),
      ...[200, 240, 280, 320, 360, 400].map((atMs) => pitched(880, atMs)),
    ];
    const { notes } = run(frames);

    expect(notes).toHaveLength(1);
    expect(notes[0]?.midi).toBe(69);
    expect(notes[0]?.cents).toBeCloseTo(0, 6);
    expect(notes[0]?.vibratoCents).toBeCloseTo(0, 6);
  });

  it('тон, удерживающийся в допуске, остаётся одной нотой', () => {
    // +/- 30 центов от опорной высоты: допуск это переваривает, но копим мы
    // по той же высоте, по которой решаем, жива ли нота.
    const frames = [
      ...[0, 40, 80, 120].map((atMs) => pitched(440, atMs)),
      ...[160, 200, 240, 280].map((atMs) => pitched(444.83, atMs)),
      ...[320, 360, 400].map((atMs) => pitched(440, atMs)),
    ];
    const { state, notes } = run(frames);

    expect(notes).toHaveLength(0);
    expect(state.open?.refMidi).toBe(69);
    expect(state.open?.centsCount).toBe(11);
  });
});

describe('feedPitchFrame — высота для вибрато', () => {
  /** MIDI из частоты. */
  const midiOf = (hz: number): number => 69 + 12 * Math.log2(hz / 440);

  /**
   * Тон с вибрато: синус ±35 центов на 5 Гц.
   *
   * Сглаживание (медиана + 1 €) — low-pass, и модуляцию он гасит. Поэтому
   * глубина вибрато меряется по СЫРОЙ высоте: иначе приложение услышало бы
   * ровный тон там, где человек поёт с вибрато.
   */
  const modulated = (): readonly PitchFrame[] => {
    const frames: PitchFrame[] = [];
    for (let index = 0; index < 50; index += 1) {
      const atMs = index * 20;
      const cents = 35 * Math.sin((2 * Math.PI * 5 * atMs) / 1000);
      frames.push(pitched(440 * 2 ** (cents / 1200), atMs));
    }
    return frames;
  };

  it('вибрато меряется по сырой высоте: значение совпадает с кадром', () => {
    let state = initialPitchTrackerState();
    let checked = 0;
    for (const frame of modulated()) {
      const update = feedPitchFrame(frame, state);
      state = update.state;
      if (update.vibratoMidi === null || frame.hz === null) continue;
      expect(update.vibratoMidi).toBeCloseTo(midiOf(frame.hz), 6);
      checked += 1;
    }

    expect(checked).toBe(50);
  });

  it('сглаженная высота модуляцию гасит, а вибрато — нет', () => {
    let state = initialPitchTrackerState();
    const vibrato: number[] = [];
    const smoothed: number[] = [];
    for (const frame of modulated()) {
      const update = feedPitchFrame(frame, state);
      state = update.state;
      if (update.vibratoMidi === null || update.smoothedMidi === null) continue;
      vibrato.push(update.vibratoMidi);
      smoothed.push(update.smoothedMidi);
    }

    const spread = (values: readonly number[]): number => Math.max(...values) - Math.min(...values);
    const vibratoSpread = spread(vibrato) * 100;
    const smoothedSpread = spread(smoothed) * 100;

    // Модуляция ±35 центов видна вся: размах около 67 центов.
    expect(vibratoSpread).toBeGreaterThan(60);
    // Сглаженная высота — почти ровный тон.
    expect(smoothedSpread).toBeLessThan(vibratoSpread * 0.8);
  });

  it('выброс детектора (прыжок на семь полутонов) не становится вибрато', () => {
    let state = initialPitchTrackerState();
    for (let atMs = 0; atMs <= 200; atMs += 20) {
      state = feedPitchFrame(pitched(440, atMs), state).state;
    }

    // Прыжок на семь полутонов (798 центов) — типичная ошибка детектора.
    const update = feedPitchFrame(pitched(698, 220), state);

    expect(update.vibratoMidi).not.toBeNull();
    expect(update.vibratoMidi).toBeCloseTo(69, 6);
    expect(update.vibratoMidi).not.toBeCloseTo(midiOf(698), 1);
  });

  it('разброс центов в ноте меряется по сырой высоте', () => {
    let state = initialPitchTrackerState();
    for (const frame of modulated()) {
      state = feedPitchFrame(frame, state).state;
    }
    state = feedPitchFrame(silenced(1020), state).state;
    state = closePitchNote(state, 1020);
    const update = feedPitchFrame(silenced(1060), state);

    expect(update.note).not.toBeNull();
    // Синус ±35 центов: разброс (σ) = 35·0.707 ≈ 24.7 цента. По сглаженной
    // высоте вышло бы около 5 центов, и порог «>30 — вибрато» из контракта
    // ноты перестал бы работать.
    expect(update.note?.vibratoCents).toBeGreaterThan(20);
    expect(update.note?.vibratoCents).toBeLessThan(30);
  });
});

describe('closePitchNote', () => {
  it('закрывает открытую ноту и отдаёт её следующим кадром', () => {
    let state = initialPitchTrackerState();
    for (const atMs of [0, 50, 100, 150]) {
      state = feedPitchFrame(pitched(440, atMs), state).state;
    }

    const closed = closePitchNote(state, 200);
    expect(closed.open).toBeNull();

    const update = feedPitchFrame(silenced(240), closed);
    expect(update.note).not.toBeNull();
    expect(update.note?.durationMs).toBe(200);
  });

  it('отбрасывает ноту короче minNoteMs', () => {
    let state = initialPitchTrackerState();
    state = feedPitchFrame(pitched(440, 0), state).state;
    state = feedPitchFrame(pitched(440, 40), state).state;

    const closed = closePitchNote(state, 60);
    const update = feedPitchFrame(silenced(80), closed);

    expect(update.note).toBeNull();
  });

  it('на состоянии без открытой ноты ничего не меняет', () => {
    const state = initialPitchTrackerState();
    expect(closePitchNote(state, 1000)).toBe(state);
  });
});

describe('feedPitchFrame — быстрый путь высоты', () => {
  /** Кадр детекции: частота → MIDI. */
  const midiOf = (hz: number): number => 69 + 12 * Math.log2(hz / 440);

  /** Шаг опроса кадров, мс: 60 Гц — как кадры браузера. */
  const FRAME_MS = 1000 / 60;

  it('высота есть, когда есть сигнал', () => {
    const update = feedPitchFrame(pitched(440, 0), initialPitchTrackerState());

    expect(update.fastMidi).not.toBeNull();
    expect(update.fastMidi).toBeCloseTo(69, 6);
  });

  it('без сигнала быстрой высоты нет', () => {
    const update = feedPitchFrame(silenced(0), initialPitchTrackerState());

    expect(update.fastMidi).toBeNull();
  });

  it('выброс детектора не попадает в быстрый путь', () => {
    let state = initialPitchTrackerState();
    for (let i = 0; i < 20; i += 1) {
      state = feedPitchFrame(pitched(440, i * FRAME_MS), state).state;
    }

    // Прыжок на семь полутонов — типичная ошибка детектора.
    const update = feedPitchFrame(pitched(698, 20 * FRAME_MS), state);

    expect(update.fastMidi).toBeCloseTo(69, 6);
    expect(update.fastMidi).not.toBeCloseTo(midiOf(698), 1);
  });

  it('скачок высоты применяется на следующем кадре, а не через три', () => {
    // Медиана по 5 кадрам держала прежнюю высоту, пока окно не набиралось
    // новым тоном: FR-01 требовал 60 мс, а получалось 130–170. Теперь
    // подозрительный скачок ждёт только ОДНОГО кадра подтверждения.
    let state = initialPitchTrackerState();
    for (let i = 0; i < 20; i += 1) {
      state = feedPitchFrame(pitched(440, i * FRAME_MS), state).state;
    }

    const jump = midiOf(660);
    const first = feedPitchFrame(pitched(660, 20 * FRAME_MS), state);
    const second = feedPitchFrame(pitched(660, 21 * FRAME_MS), first.state);

    // Первый кадр: держим прежнюю высоту.
    expect(first.fastMidi).toBeCloseTo(69, 6);
    // Второй кадр: скачок подтверждён — применяем.
    expect(second.fastMidi).toBeCloseTo(jump, 6);
  });

  it('одиночный выброс отбрасывается, а не применяется следующим кадром', () => {
    let state = initialPitchTrackerState();
    for (let i = 0; i < 20; i += 1) {
      state = feedPitchFrame(pitched(440, i * FRAME_MS), state).state;
    }

    const spike = feedPitchFrame(pitched(698, 20 * FRAME_MS), state);
    const after = feedPitchFrame(pitched(440, 21 * FRAME_MS), spike.state);

    expect(after.fastMidi).toBeCloseTo(69, 6);
  });

  it('малый ход высоты применяется сразу, без ожидания подтверждения', () => {
    let state = initialPitchTrackerState();
    for (let i = 0; i < 20; i += 1) {
      state = feedPitchFrame(pitched(440, i * FRAME_MS), state).state;
    }

    // Полутон — обычное движение свиста, подтверждать его не нужно.
    const hz = 440 * 2 ** (1 / 12);
    const update = feedPitchFrame(pitched(hz, 20 * FRAME_MS), state);

    // Движение началось сразу: значение ушло от прежней высоты (точное
    // значение задаёт фильтр 1 €, он сглаживает шаг).
    expect(update.fastMidi).toBeGreaterThan(69.1);
    expect(update.fastMidi).toBeLessThanOrEqual(70);
  });

  it('глиссандо не теряется: движение применяется целиком', () => {
    let state = initialPitchTrackerState();
    for (let i = 0; i < 20; i += 1) {
      state = feedPitchFrame(pitched(440, i * FRAME_MS), state).state;
    }

    // Скачок задержан на кадр, но движение продолжается — значит, это не
    // выброс, и применять надо текущую высоту, а не ступеньку.
    const first = feedPitchFrame(pitched(660, 20 * FRAME_MS), state);
    const second = feedPitchFrame(pitched(880, 21 * FRAME_MS), first.state);

    expect(second.fastMidi).toBeCloseTo(midiOf(880), 6);
  });

  it('реагирует быстрее сглаженного: догоняет высоту раньше', () => {
    let state = initialPitchTrackerState();
    for (let i = 0; i < 30; i += 1) {
      state = feedPitchFrame(pitched(440, i * FRAME_MS), state).state;
    }

    // Высота поехала на 60 цент (внутри допуска ноты — нота остаётся жить).
    const target = 69 + 0.6;
    const hz = 440 * 2 ** (0.6 / 12);
    let fastError = Number.POSITIVE_INFINITY;
    let smoothError = Number.POSITIVE_INFINITY;
    for (let i = 0; i < 6; i += 1) {
      const update = feedPitchFrame(pitched(hz, (30 + i) * FRAME_MS), state);
      state = update.state;
      const at = 30 + i;
      if (at === 30) {
        fastError = Math.abs((update.fastMidi ?? Number.NaN) - target);
        smoothError = Math.abs((update.smoothedMidi ?? Number.NaN) - target);
      }
    }

    expect(fastError).toBeLessThan(smoothError);
  });

  it('набирает ошибку медленнее сглаженного: отклик ближе к FR-01', () => {
    let state = initialPitchTrackerState();
    for (let i = 0; i < 30; i += 1) {
      state = feedPitchFrame(pitched(440, i * FRAME_MS), state).state;
    }

    const target = 69 + 0.6;
    const hz = 440 * 2 ** (0.6 / 12);
    const errors = { fast: [] as number[], smooth: [] as number[] };
    for (let i = 0; i < 6; i += 1) {
      const update = feedPitchFrame(pitched(hz, (30 + i) * FRAME_MS), state);
      state = update.state;
      errors.fast.push(Math.abs((update.fastMidi ?? Number.NaN) - target));
      errors.smooth.push(Math.abs((update.smoothedMidi ?? Number.NaN) - target));
    }

    // Через два кадра быстрый путь уже ближе, чем сглаженный.
    const fastAt2 = errors.fast[2] ?? Number.NaN;
    const smoothAt2 = errors.smooth[2] ?? Number.NaN;
    expect(fastAt2).toBeLessThan(smoothAt2);
    // И за оставшиеся кадры он не отстаёт.
    const fastAt5 = errors.fast[5] ?? Number.NaN;
    const smoothAt5 = errors.smooth[5] ?? Number.NaN;
    expect(fastAt5).toBeLessThan(smoothAt5);
  });
});
