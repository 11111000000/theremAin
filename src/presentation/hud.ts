/**
 * Индикатор ноты.
 *
 * Файл разделён надвое намеренно: `hudView` — чистая функция представления
 * (что показывать), `createHud` — тонкий слой DOM (как показать). Разделение
 * нужно потому, что в проекте нет jsdom: проверять логику индикатора на
 * настоящих DOM-узлах нечем, а проверять «что именно написано на экране» —
 * можно и нужно.
 */

import type { Session, SessionMode, SessionState } from '~/application/session';
import type { AudioStatus } from '~/infrastructure/audio/engine';
import { hitTextOf } from '~/presentation/rhythmText';
import { RHYTHM_STYLES } from '~/domain/pattern/style';

/** Что индикатор показывает: тексты и числа, без DOM. */
export type HudView = {
  /** Имя ноты и центы: «A4 +12¢». Без ноты — «—». */
  readonly noteText: string;
  /** Отклонение в центах со знаком: «+12¢», «0¢», «−7¢». */
  readonly centsText: string;
  /** Уровень микрофона, 0…1. */
  readonly level: number;
  /** Текст кнопки: «Включить микрофон» или «Выключить». */
  readonly buttonText: string;
  /** Последнее сообщение журнала или пустая строка. */
  readonly logText: string;
  /**
   * Последний удар: «точно 12 мс» или пустая строка.
   *
   * Пусто, а не «—»: индикатор должен молчать, пока есть что сказать.
   */
  readonly hitText: string;
  /** «луп: 4 удара · 120 BPM» или пустая строка, пока лупа нет. */
  readonly loopText: string;
  /**
   * Можно ли замыкать петлю вручную.
   *
   * Пока цикл открыт (человек хлопает), кнопка «замкнуть» нужна: иногда
   * ждать паузы не хочется — фраза уже кончилась.
   */
  readonly canCloseLoop: boolean;
  /** Статус звука; пустая строка, когда всё в порядке. */
  readonly statusText: string;
};

/** Канал уровня микрофона: единственное, что шкала показывает. */
const LEVEL_CHANNEL = 'mic.level';

/** Знак минуса — типографский: он не путается с дефисом в мелком шрифте. */
const MINUS_SIGN = '−';

/** Символ цента. */
const CENT_SIGN = '¢';

/** Текст кнопки в режиме ожидания. */
const START_BUTTON_TEXT = 'Включить микрофон';

/** Текст кнопки во время слушания. */
const STOP_BUTTON_TEXT = 'Выключить';

/**
 * Текст кнопки во время запуска.
 *
 * Пока идёт старт, кнопка не предлагает ни «включить», ни «выключить»:
 * источник ещё не готов, и обе формулировки были бы неправдой.
 */
const STARTING_BUTTON_TEXT = 'Включаю…';

/** Текст кнопки для режима сессии. */
const buttonTextFor = (mode: SessionMode): string => {
  if (mode === 'listening') return STOP_BUTTON_TEXT;
  if (mode === 'starting') return STARTING_BUTTON_TEXT;
  return START_BUTTON_TEXT;
};

/**
 * Отклонение в центах со знаком.
 *
 * Знак важен: «+12¢» — это «чуть выше опорной ноты», а «12¢» — это
 * «двенадцать центов», и человек, настраивающий инструмент на слух, читает
 * именно первое. Ноль остаётся без знака: «+0¢» выглядит как ошибка.
 */
const formatCents = (cents: number): string => {
  if (!Number.isFinite(cents)) return `0${CENT_SIGN}`;
  const rounded = Math.round(cents);
  if (rounded === 0) return `0${CENT_SIGN}`;
  const sign = rounded > 0 ? '+' : MINUS_SIGN;
  return `${sign}${Math.abs(rounded)}${CENT_SIGN}`;
};

/**
 * Представление состояния сессии для индикатора.
 *
 * Функция ничего не знает про микрофон: она берёт канал по имени и показывает
 * его значение. Что за канал и о чём он — решает вызывающий.
 */
export const hudView = (
  state: SessionState,
  options: { readonly audioStatus?: AudioStatus } = {},
): HudView => {
  const note = state.note;
  const centsText = note === null ? `0${CENT_SIGN}` : formatCents(note.cents);
  const rawLevel = state.channels.get(LEVEL_CHANNEL) ?? 0;
  const level = Math.min(Math.max(rawLevel, 0), 1);
  const lastLog = state.log[state.log.length - 1];

  const rhythm = state.rhythm;
  const hitText = hitTextOf(rhythm.lastHit);
  // Стиль в строке лупа: человек должен видеть, в какой манере приложение
  // играет его удары, — иначе переключатель стилей выглядит как декорация.
  const styleLabel = rhythm.style === 'straight'
    ? ''
    : ` · ${RHYTHM_STYLES.find((style) => style.id === rhythm.style)?.label ?? ''}`;
  // Ноты мелодии — отдельным счётом: человек должен видеть, что мелодия
  // записана, а не только слышать её в петле.
  const melodyText = rhythm.melodyNotes > 0
    ? ` · ${rhythm.melodyNotes} ${pluralNotes(rhythm.melodyNotes)}`
    : '';
  const loopText = rhythm.pattern.hits.length === 0
    ? ''
    : `луп: ${rhythm.pattern.hits.length} ${pluralHits(rhythm.pattern.hits.length)} · ${Math.round(rhythm.tempoBpm)} BPM${melodyText}${styleLabel}`;
  const canCloseLoop = rhythm.pattern.hits.length > 0 && rhythm.pattern.cycleMs <= 0;

  return {
    noteText: note === null ? '—' : `${note.name} ${centsText}`,
    centsText,
    level,
    buttonText: buttonTextFor(state.mode),
    logText: lastLog ?? '',
    hitText,
    loopText,
    canCloseLoop,
    statusText: audioStatusText(options.audioStatus),
  };
};

/** Русское склонение: 1 удар, 2 удара, 5 ударов. */
/** Русские окончания для счёта нот. */
const pluralNotes = (count: number): string => {
  const mod100 = count % 100;
  const mod10 = count % 10;
  if (mod100 >= 11 && mod100 <= 14) return 'нот';
  if (mod10 === 1) return 'нота';
  if (mod10 >= 2 && mod10 <= 4) return 'ноты';
  return 'нот';
};

const pluralHits = (count: number): string => {
  const mod100 = count % 100;
  const mod10 = count % 10;
  if (mod100 >= 11 && mod100 <= 14) return 'ударов';
  if (mod10 === 1) return 'удар';
  if (mod10 >= 2 && mod10 <= 4) return 'удара';
  return 'ударов';
};

/**
 * Статус звука одной строкой.
 *
 * «Suspended» — не поломка: браузер не даёт звучать без жеста. Человеку
 * нужно сказать, что делать, а не показывать страшное слово.
 */
const audioStatusText = (status: AudioStatus | undefined): string => {
  if (status === 'suspended') return 'звук притих: браузер ждёт нажатия — нажми кнопку ещё раз';
  if (status === 'closed') return 'звук закрыт — перезагрузи страницу';
  return '';
};

export type HudOptions = {
  readonly session: Session;
  /** Что сделать до запуска сессии: разбудить звук, спросить пользователя. */
  readonly onStart?: () => void | Promise<void>;
  /** Состояние звука: «звучит / притих / закрыт». */
  readonly audioStatus?: () => AudioStatus;
};

export type Hud = {
  /** Элемент индикатора: его вставляет оркестратор. */
  readonly element: HTMLElement;
  /** Отписаться и убрать слушателей. */
  readonly destroy: () => void;
};

/**
 * Создать индикатор.
 *
 * Элемент в `document.body` не добавляется: вставка — дело вызывающего,
 * иначе индикатор нельзя было бы положить в нужное место страницы.
 */
export const createHud = (options: HudOptions): Hud => {
  const { session, onStart } = options;

  const root = document.createElement('div');
  root.className = 'hud';

  const note = document.createElement('div');
  note.className = 'hud__note';

  const level = document.createElement('progress');
  level.className = 'hud__level';
  level.max = 1;

  const button = document.createElement('button');
  button.className = 'hud__button';
  button.type = 'button';

  const log = document.createElement('div');
  log.className = 'hud__log';

  const hit = document.createElement('div');
  hit.className = 'hud__hit';

  const loop = document.createElement('div');
  loop.className = 'hud__loop';

  const clear = document.createElement('button');
  clear.className = 'hud__clear';
  clear.type = 'button';
  clear.textContent = '×';
  clear.title = 'Очистить луп';
  clear.addEventListener('click', () => {
    session.clearLoop();
  });

  // Замкнуть петлю вручную: пауза обычно закрывает цикл сама, но человек
  // знает, где кончилась фраза, лучше машины.
  const closeLoop = document.createElement('button');
  closeLoop.className = 'hud__clear';
  closeLoop.type = 'button';
  closeLoop.textContent = '⏎';
  closeLoop.title = 'Замкнуть петлю сейчас';
  closeLoop.addEventListener('click', () => {
    session.closeLoopNow();
  });

  // Выгрузка петли в JSON: ритм уходит в DAW или в другое приложение.
  const copyLoop = document.createElement('button');
  copyLoop.className = 'hud__clear';
  copyLoop.type = 'button';
  copyLoop.textContent = '⤓';
  copyLoop.title = 'Скопировать петлю (JSON)';
  copyLoop.addEventListener('click', () => {
    const json = session.loopJson();
    const clipboard = globalThis.navigator?.clipboard;
    if (clipboard === undefined) {
      session.pushLog('Буфер обмена недоступен: петлю не скопировать');
      return;
    }
    void clipboard.writeText(json).then(
      () => session.pushLog('Петля скопирована в буфер обмена'),
      () => session.pushLog('Не удалось скопировать петлю'),
    );
  });

  const status = document.createElement('div');
  status.className = 'hud__status';

  root.append(note, level, button, hit, loop, clear, closeLoop, copyLoop, status, log);

  const render = (state: SessionState): void => {
    const audioStatus = options.audioStatus?.();
    const view = hudView(state, audioStatus === undefined ? {} : { audioStatus });
    note.textContent = view.noteText;
    level.value = view.level;
    button.textContent = view.buttonText;
    hit.textContent = view.hitText;
    loop.textContent = view.loopText;
    status.textContent = view.statusText;
    // Кнопка очистки появляется вместе с лупом: пустой луп чистить нечего,
    // а лишний «×» на экране — только шум.
    clear.hidden = view.loopText === '';
    // Замыкать нечего, пока фраза не записана; копировать нечего, пока
    // лупа нет.
    closeLoop.hidden = !view.canCloseLoop;
    copyLoop.hidden = view.loopText === '';
    // Пока идёт запуск, кнопка не нажимается: второй клик запустил бы
    // микрофон второй раз, а один из захватов остался бы включённым.
    button.disabled = state.mode === 'starting';
    log.textContent = view.logText;
  };

  /** Запуск уже готовится: клики до его конца игнорируются. */
  let pending = false;

  const onClick = (): void => {
    const mode = session.state().mode;
    if (mode === 'listening') {
      session.stop();
      return;
    }
    if (mode === 'starting' || pending) {
      // Запуск уже идёт (или уже готовится): второй клик не должен завести
      // вторую сессию.
      return;
    }
    pending = true;
    // Подготовка может упасть (например, звук не проснулся): сбой не должен
    // ронять интерфейс — сессия запишет в журнал свои собственные сбои.
    const prepare =
      onStart === undefined ? Promise.resolve() : Promise.resolve().then(() => onStart());
    void prepare
      .then(() => session.start())
      .catch(() => undefined)
      .then(() => {
        pending = false;
      });
  };

  button.addEventListener('click', onClick);
  const unsubscribe = session.subscribe(render);
  render(session.state());

  return {
    element: root,
    destroy: () => {
      unsubscribe();
      button.removeEventListener('click', onClick);
      root.replaceChildren();
    },
  };
};
