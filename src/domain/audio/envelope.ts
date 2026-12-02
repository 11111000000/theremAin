/**
 * Гейт голоса: артикуляция ноты (T1 плана «собрать термен»).
 *
 * Проблема, которую это решает: голос звучит непрерывным дроном, пока
 * человек свистит. У настоящего термена нота «начинается» и «заканчивается»:
 * динамика проходит порог — атака, ушла ниже — релиз. Порог с гистерезисом,
 * а не один: одиночный порог на шумном уровне дал бы дребезг
 * «нота-тишина-нота» на каждом кадре микрофона.
 *
 * Гейт — домен: он чистая функция от уровня, без Web Audio. Атака и релиз
 * по времени — забота движка (рампы), здесь только решение «открыть/закрыть».
 */

/** Состояние гейта: открыт или закрыт. */
export type VoiceGateState = {
  readonly open: boolean;
};

/** Пороги гейта. */
export type VoiceGateTune = {
  /** Уровень, открывающий гейт: тихий свист уже должен звучать. */
  readonly openLevel: number;
  /** Уровень, закрывающий гейт: ниже — тишина, но с запасом от шума. */
  readonly closeLevel: number;
};

/** Умолчания: свист заметно громче комнаты, пороги с запасом. */
export const DEFAULT_VOICE_GATE: VoiceGateTune = {
  openLevel: 0.14,
  closeLevel: 0.07,
};

/**
 * Обновить гейт по уровню.
 *
 * Гистерезис: закрытый гейт открывается только выше `openLevel`, открытый
 * закрывается только ниже `closeLevel`. Между порогами гейт держит
 * прежнее состояние — ровно то, что нужно артикуляции: нота не «мигает»
 * на границе громкости.
 */
export const updateVoiceGate = (
  level: number,
  state: VoiceGateState,
  tune: VoiceGateTune = DEFAULT_VOICE_GATE,
): VoiceGateState => {
  if (!Number.isFinite(level)) return state;
  if (state.open) {
    if (level < tune.closeLevel) return { open: false };
    return state;
  }
  if (level >= tune.openLevel) return { open: true };
  return state;
};
