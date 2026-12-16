/**
 * Драйвер гармонии: когда приложение подыгрывает свисту.
 *
 * Правила — в домене (`domain/harmony`), здесь только оркестровка: следить
 * за нотой человека, ждать, пока она устоится, и звать порт.
 *
 * Ответ — в обе стороны: человек замолчал → гармония отпускает ноту
 * (releaseHarmony), человек запел выше → гармония переходит на новую
 * ступень. Это и есть «подыгрывать»: не фон, а ответ.
 */

import {
  AUDIBLE_LEVEL,
  HARMONY_NOTE_MS,
  HARMONY_REFRESH_MS,
  QUIET_LEVEL,
  STABLE_MS,
  chooseHarmony,
  isStableNote,
} from '~/domain/harmony/harmony';
import type { SoundPort } from '~/domain/params/types';
import { VOICE_LEVEL_PARAM } from '~/application/voiceLevel';

/** Состояние гармонии: что сейчас звучит в ответ на голос. */
export type HarmonyState = {
  /** Нота гармонии, MIDI; null — молчит. */
  readonly activeMidi: number | null;
  /** Интервал к голосу человека, в полутонах. */
  readonly interval: number | null;
};

/** Драйвер гармонии. */
export type HarmonyDriver = {
  /**
   * Сообщить текущее состояние голоса.
   *
   * @param note    нота человека (MIDI) или null — голоса нет
   * @param applied карта применённых параметров (нужен уровень голоса)
   * @param tsMs    время, мс аудио-часов
   */
  readonly update: (
    note: { readonly midi: number } | null,
    applied: ReadonlyMap<string, number>,
    tsMs: number,
  ) => void;
  /** Отпустить гармонию (источник выключен, голос пропал). */
  readonly release: () => void;
  readonly state: () => HarmonyState;
};

/** Порт звука: только те две операции, что нужны гармонии. */
export type HarmonyPort = Pick<SoundPort, 'playHarmony' | 'releaseHarmony'>;

/**
 * Параметр уровня по умолчанию — общий для гармонии и баса.
 *
 * Имя параметра, а не канала источника: громкость может вести любой
 * источник через привязку, а сопровождение следит за результатом.
 */
export const HARMONY_LEVEL_PARAM = VOICE_LEVEL_PARAM;

/** Создать драйвер гармонии. Молчит до первого `update`. */
export const createHarmony = (deps: {
  readonly port: HarmonyPort;
  readonly levelParam?: string;
}): HarmonyDriver => {
  const levelParam = deps.levelParam ?? VOICE_LEVEL_PARAM;
  let lastMidi: number | null = null;
  /** С какого момента текущая нота держится. */
  let stableSinceMs: number | null = null;
  let activeMidi: number | null = null;
  let interval: number | null = null;
  let lastPlayMs = Number.NEGATIVE_INFINITY;

  const release = (): void => {
    if (activeMidi === null) return;
    deps.port.releaseHarmony();
    activeMidi = null;
    interval = null;
  };

  const update = (
    note: { readonly midi: number } | null,
    applied: ReadonlyMap<string, number>,
    tsMs: number,
  ): void => {
    const level = applied.get(levelParam) ?? 0;
    // Голоса нет или он тише порога — гармония замолкает.
    if (note === null || !Number.isFinite(level) || level < QUIET_LEVEL) {
      release();
      lastMidi = null;
      stableSinceMs = null;
      return;
    }
    if (!Number.isFinite(tsMs)) return;
    // Тихий, но слышный голос: гармония ещё не нужна, но и не отпускаем.
    if (level < AUDIBLE_LEVEL) return;

    if (!isStableNote(lastMidi, note.midi)) {
      // Ступень сменилась: ждём, пока она устоится.
      lastMidi = note.midi;
      stableSinceMs = tsMs;
      return;
    }
    if (stableSinceMs === null) stableSinceMs = tsMs;
    if (tsMs - stableSinceMs < STABLE_MS) return;

    const choice = chooseHarmony(note.midi);
    if (choice === null) return;

    // Переподтверждаем ноту, чтобы гармония следовала за голосом, а не
    // тянула одну высоту до конца.
    if (choice.midi !== activeMidi || tsMs - lastPlayMs >= HARMONY_REFRESH_MS) {
      deps.port.playHarmony(choice.midi, HARMONY_NOTE_MS, tsMs);
      activeMidi = choice.midi;
      interval = choice.interval;
      lastPlayMs = tsMs;
    }
  };

  return {
    update,
    release,
    state: (): HarmonyState => ({ activeMidi, interval }),
  };
};
