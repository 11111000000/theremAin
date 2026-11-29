import { describe, expect, it } from 'vitest';

import { createParrotMode } from '~/application/parrotMode';
import type { SoundPort } from '~/domain/params/types';

/** 120 BPM, 1/16 — шаг 125 мс, фраза 32 шага = 4000 мс. */
const STEP_MS = 125;
// Хвост демонстрации: фаза listen открывается на 1000 + 4000 + 500.
const DEMO_END = 5500;
// Окно повтора = длина фразы (4000) + хвост 1000.
const LISTEN_END = DEMO_END + 5000;

const makeParrot = () => {
  let clock = 1000;
  let onWindow: (fromMs: number, toMs: number) => void = () => undefined;
  let starts = 0;
  let stops = 0;
  const triggers: { readonly timeMs: number; readonly strength: number }[] = [];
  const port: SoundPort = {
    nowMs: () => clock,
    applyParam: () => undefined,
    playNote: () => undefined,
    playHarmony: () => undefined,
    releaseHarmony: () => undefined,
    releaseBass: () => undefined,
    trigger: (_action, strength, atMs) => {
      triggers.push({ timeMs: atMs ?? clock, strength });
    },
  };
  const parrot = createParrotMode({
    port,
    createScheduler: (options) => {
      onWindow = options.onWindow;
      return {
        start: () => {
          starts += 1;
        },
        stop: () => {
          stops += 1;
        },
      };
    },
  });
  return {
    parrot,
    triggers,
    starts: () => starts,
    stops: () => stops,
    fire: (fromMs: number, toMs: number) => onWindow(fromMs, toMs),
    setClock: (value: number) => {
      clock = value;
    },
  };
};

describe('parrotMode', () => {
  it('старт: фаза demo, фраза сгенерирована, планировщик запущен', () => {
    const { parrot, starts } = makeParrot();
    parrot.start();

    const state = parrot.state();
    expect(state.phase).toBe('demo');
    expect(state.round).toBe(1);
    expect(state.phrase?.beats).toBe(8);
    expect(starts()).toBe(1);
  });

  it('демонстрация планирует эталонные удары в свои окна', () => {
    const { parrot, triggers, fire } = makeParrot();
    parrot.start();
    triggers.length = 0;

    // Окно [1000, 1120): в него попадает шаг 0 (t=1000).
    fire(1000, 1120);
    expect(triggers).toEqual([{ timeMs: 1000, strength: 0.9 }]);
  });

  it('конец демонстрации открывает повтор', () => {
    const { parrot, fire } = makeParrot();
    parrot.start();
    fire(1000, DEMO_END); // окно доезжает до конца демонстрации

    expect(parrot.state().phase).toBe('listen');
  });

  it('точное повторение — отчёт «все доли, сдано»', () => {
    const { parrot, fire, setClock } = makeParrot();
    parrot.start();
    fire(1000, DEMO_END); // demo → listen; listenStart = DEMO_END

    const state = parrot.state();
    const phrase = state.phrase!;
    for (const step of phrase.steps) {
      setClock(DEMO_END + step * STEP_MS + 10);
      parrot.handleHit(DEMO_END + step * STEP_MS + 10, 0.8);
    }

    const done = parrot.state();
    expect(done.phase).toBe('done');
    expect(done.report?.matchedBeats).toBe(6);
    expect(done.report?.passed).toBe(true);
  });

  it('окно повтора закрывается по дедлайну даже без ударов', () => {
    const { parrot, fire, stops } = makeParrot();
    parrot.start();
    fire(1000, DEMO_END); // listen с DEMO_END по LISTEN_END
    fire(LISTEN_END, LISTEN_END + 120); // дедлайн прошёл

    const state = parrot.state();
    expect(state.phase).toBe('done');
    expect(state.report?.matchedBeats).toBe(0);
    expect(state.report?.passed).toBe(false);
    expect(stops()).toBe(1);
  });

  it('удары вне фазы повтора игнорируются', () => {
    const { parrot, fire } = makeParrot();
    parrot.start();
    // Фаза demo: стучать «рано».
    parrot.handleHit(2000, 0.9);
    fire(1000, DEMO_END);
    parrot.handleHit(LISTEN_END + 1, 0.9); // после дедлайна — попытка закрыта

    const state = parrot.state();
    expect(state.phase).toBe('done');
    expect(state.report?.matchedBeats).toBe(0);
  });

  it('рестарт после отчёта — новая попытка, новая фраза', () => {
    const { parrot, fire, setClock } = makeParrot();
    parrot.start();
    fire(1000, 5000);
    const first = parrot.state().phrase;
    setClock(7000);
    parrot.start();

    const state = parrot.state();
    expect(state.phase).toBe('demo');
    expect(state.round).toBe(2);
    expect(state.report).toBeNull();
    // Часы уехали на 2000 мс — seed другой, фраза другая.
    expect(state.phrase).not.toEqual(first);
  });

  it('stop возвращает режим в idle и глушит планировщик', () => {
    const { parrot, stops } = makeParrot();
    parrot.start();
    parrot.stop();

    expect(parrot.state().phase).toBe('idle');
    expect(stops()).toBe(1);
  });

  it('подписчик получает состояние и отписывается по-настоящему', () => {
    const { parrot } = makeParrot();
    const seen: string[] = [];
    const unsubscribe = parrot.subscribe((state) => {
      seen.push(state.phase);
    });

    parrot.start();
    unsubscribe();
    parrot.stop();

    expect(seen).toEqual(['demo']);
  });
});
