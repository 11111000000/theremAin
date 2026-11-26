import { afterEach, describe, expect, it, vi } from 'vitest';

import { createMidiAdapter } from '~/infrastructure/adapters/midiAdapter';
import type { MidiAccess } from '~/infrastructure/adapters/midiAdapter';
import type { AdapterContext, InputEvent } from '~/domain/bus/types';

type MessageHandler = (event: { readonly data: Uint8Array }) => void;

const makeAccess = (): { readonly access: MidiAccess; readonly fire: (data: number[]) => void } => {
  const input = { onmidimessage: null as MessageHandler | null };
  const access: MidiAccess = { inputs: new Map([['input-1', input]]) };
  return {
    access,
    fire: (data) => input.onmidimessage?.({ data: Uint8Array.from(data) }),
  };
};

const makeContext = (): {
  readonly ctx: AdapterContext;
  readonly events: InputEvent[];
  readonly logs: string[];
} => {
  const events: InputEvent[] = [];
  const logs: string[] = [];
  return {
    events,
    logs,
    ctx: {
      nowMs: () => 9000,
      emit: (event) => {
        events.push(event);
      },
      requestPermission: async () => true,
      log: (message) => {
        logs.push(message);
      },
    },
  };
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('midiAdapter', () => {
  it('note on — триггер с номером ноты и силой скорости', async () => {
    const { access, fire } = makeAccess();
    const adapter = createMidiAdapter({ access });
    const { ctx, events } = makeContext();

    await adapter.start(ctx);
    fire([0x90, 60, 100]);

    const note = events.find((e) => e.kind === 'trigger');
    expect(note).toMatchObject({ channel: 'midi.note', strength: 100 / 127, label: '60', tsMs: 9000 });
  });

  it('note off и note on с нулевой скоростью — не события', async () => {
    const { access, fire } = makeAccess();
    const adapter = createMidiAdapter({ access });
    const { ctx, events } = makeContext();

    await adapter.start(ctx);
    fire([0x80, 60, 0]);
    fire([0x90, 60, 0]);

    expect(events).toHaveLength(0);
  });

  it('CC1 и CC64 — оси модуляции и педали, прочие CC игнорируются', async () => {
    const { access, fire } = makeAccess();
    const adapter = createMidiAdapter({ access });
    const { ctx, events } = makeContext();

    await adapter.start(ctx);
    fire([0xb0, 1, 64]);
    fire([0xb0, 64, 127]);
    fire([0xb0, 74, 100]);

    const mod = events.find((e) => e.kind === 'axis' && (e as { channel: string }).channel === 'midi.mod');
    const sustain = events.find((e) => e.kind === 'axis' && (e as { channel: string }).channel === 'midi.sustain');
    expect(mod).toMatchObject({ value: 64 / 127 });
    expect(sustain).toMatchObject({ value: 1 });
    expect(events).toHaveLength(2);
  });

  it('pitch bend из 14 бит нормируется в 0…1', async () => {
    const { access, fire } = makeAccess();
    const adapter = createMidiAdapter({ access });
    const { ctx, events } = makeContext();

    await adapter.start(ctx);
    // 16383 = центр? нет: центр 14 бит — 8192. Средний байт 0, старший 64 → 8192.
    fire([0xe0, 0, 64]);

    const bend = events.find((e) => e.kind === 'axis');
    expect(bend).toMatchObject({ channel: 'midi.bend' });
    // 8192/16383 = 0.50003…: центр 14 бит не даёт ровно 0.5, и это правда
    // спецификации MIDI, а не погрешность реализации.
    expect((bend as { value: number }).value).toBeCloseTo(0.5, 4);
  });

  it('отказ доступа — тихий журнал', async () => {
    vi.stubGlobal('navigator', {
      requestMIDIAccess: vi.fn(async () => {
        throw new Error('denied');
      }),
    });
    const adapter = createMidiAdapter();
    const { ctx, logs } = makeContext();

    await adapter.start(ctx);

    expect(logs.join(' ')).toContain('не выдан');
  });

  it('нет Web MIDI — тихий журнал', async () => {
    vi.stubGlobal('navigator', {});
    const adapter = createMidiAdapter();
    const { ctx, logs } = makeContext();

    await adapter.start(ctx);

    expect(logs.join(' ')).toContain('недоступен');
  });

  it('stop снимает слушатели MIDI-входов', async () => {
    const { access, fire } = makeAccess();
    const adapter = createMidiAdapter({ access });
    const { ctx, events } = makeContext();

    await adapter.start(ctx);
    adapter.stop();
    fire([0x90, 60, 100]);

    expect(events).toHaveLength(0);
  });
});
