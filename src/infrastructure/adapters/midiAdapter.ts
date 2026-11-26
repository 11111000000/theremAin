/**
 * Адаптер MIDI-входа: клавиатура/контроллер как источник (M6).
 *
 * Каналы:
 *   `midi.note`     — триггер: note on (label = номер ноты 0…127,
 *     сила = скорость)
 *   `midi.mod`      — ось: модуляция CC1 (0…1)
 *   `midi.sustain`  — ось: педаль CC64 (0…1)
 *   `midi.bend`     — ось: pitch bend (0…1 из 14 бит)
 *
 * Web MIDI требует разрешения (диалог браузера) и есть не везде
 * (Safari — нет, docs/INPUT-BUS.md §6): поэтому источник НЕ автостартовый,
 * запуск по кнопке, отказ — тихий журнал.
 *
 * Заметка для редактора привязок: произвольные CC-каналы не объявлены —
 * их десятки, и статический список превратился бы в мусор. Живой CC-маппинг
 * — отдельная задача, не деталь этого адаптера.
 */

import type {
  AdapterContext,
  Capability,
  InputAdapter,
} from '~/domain/bus/types';

/** Статусы MIDI: note off/on, control change, pitch bend. */
const NOTE_OFF_STATUS = 0x80;
const NOTE_ON_STATUS = 0x90;
const CC_STATUS = 0xb0;
const BEND_STATUS = 0xe0;

/** Номер контроллера модуляции. */
const MODULATION_CC = 1;

/** Номер контроллера педали sustain. */
const SUSTAIN_CC = 64;

/** Диапазон pitch bend: 14 бит, 0…16383. */
const BEND_RANGE = 16383;

/** Доступ к MIDI, который нужен адаптеру (для подмены в тестах). */
export type MidiAccess = {
  readonly inputs: Map<string, { onmidimessage: ((event: { readonly data: Uint8Array }) => void) | null }>;
};

export type MidiAdapterOptions = {
  readonly sourceId?: string;
  readonly access?: MidiAccess;
};

/** Создать адаптер MIDI. Источник при создании не активен. */
export const createMidiAdapter = (options?: MidiAdapterOptions): InputAdapter => {
  const sourceId = options?.sourceId ?? 'midi';

  const capabilities: readonly Capability[] = [
    { channel: 'midi.note', label: 'MIDI-нота', kind: 'trigger' },
    { channel: 'midi.mod', label: 'Модуляция (CC1)', kind: 'axis', range: { min: 0, max: 1 } },
    { channel: 'midi.sustain', label: 'Педаль (CC64)', kind: 'axis', range: { min: 0, max: 1 } },
    { channel: 'midi.bend', label: 'Pitch bend', kind: 'axis', range: { min: 0, max: 1 } },
  ];

  let context: AdapterContext | null = null;
  let boundInputs: MidiAccess['inputs'] | null = null;

  const onMessage = (event: { readonly data: Uint8Array }): void => {
    const ctx = context;
    if (ctx === null) return;
    const [status, data1, data2] = event.data;
    if (status === undefined || data1 === undefined || data2 === undefined) return;

    const command = status & 0xf0;
    const nowMs = ctx.nowMs();
    if (command === NOTE_ON_STATUS && data2 > 0) {
      ctx.emit({
        kind: 'trigger',
        source: sourceId,
        channel: 'midi.note',
        tsMs: nowMs,
        strength: data2 / 127,
        label: String(data1),
      });
      return;
    }
    if (command === NOTE_OFF_STATUS || (command === NOTE_ON_STATUS && data2 === 0)) {
      // Note off — не событие для привязок: у удара нет «отпускания».
      return;
    }
    if (command === CC_STATUS) {
      const value = data2 / 127;
      if (data1 === MODULATION_CC) {
        ctx.emit({ kind: 'axis', source: sourceId, channel: 'midi.mod', value, tsMs: nowMs, confidence: 1 });
      } else if (data1 === SUSTAIN_CC) {
        ctx.emit({ kind: 'axis', source: sourceId, channel: 'midi.sustain', value, tsMs: nowMs, confidence: 1 });
      }
      return;
    }
    if (command === BEND_STATUS) {
      // 14 бит: младший и старший байт складываются в 0…16383.
      const bend14 = data1 | (data2 << 7);
      ctx.emit({ kind: 'axis', source: sourceId, channel: 'midi.bend', value: bend14 / BEND_RANGE, tsMs: nowMs, confidence: 1 });
    }
  };

  return {
    id: sourceId,
    title: 'MIDI-вход',
    capabilities,
    autoStart: false,

    start: async (ctx: AdapterContext): Promise<void> => {
      let access: MidiAccess;
      if (options?.access !== undefined) {
        access = options.access;
      } else {
        // Настоящий DOM-тип MIDIAccess структурно совместим с нашим узким
        // MidiAccess (нас интересуют только inputs и onmidimessage), но не
        // совпадает по сигнатуре Map — потому честный cast через unknown.
        const request = (globalThis.navigator as {
          requestMIDIAccess?: (options?: MIDIOptions) => Promise<MIDIAccess>;
        }).requestMIDIAccess;
        if (request === undefined) {
          ctx.log('MIDI: недоступен в этом браузере — источник выключен');
          return;
        }
        try {
          access = (await request.call(globalThis.navigator)) as unknown as MidiAccess;
        } catch {
          ctx.log('MIDI: доступ не выдан — источник выключен');
          return;
        }
      }

      context = ctx;
      boundInputs = access.inputs;
      for (const input of access.inputs.values()) {
        input.onmidimessage = onMessage;
      }
    },

    stop: (): void => {
      for (const input of boundInputs?.values() ?? []) {
        input.onmidimessage = null;
      }
      boundInputs = null;
      context = null;
    },
  };
};
