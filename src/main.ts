/**
 * Точка входа: собирает приложение из слоёв.
 *
 * Что здесь происходит
 * --------------------
 * 1. Реестр собирает источники (камера) и привязки по умолчанию.
 * 2. Сессия принимает события шины, гонит их через движок привязок и отдаёт
 *    значения живых параметров в звук — через порт.
 * 3. Звуковой движок создаётся лениво, по первому нажатию: браузер не
 *    запускает звуковой контекст без жеста пользователя, а контекст,
 *    созданный мимо жеста, на iOS остаётся suspended навсегда.
 * 4. Индикатор показывает текущую ноту, уровень и состояние.
 *
 * Почему порт звука — «отложенный»
 * ---------------------------------
 * Звука в момент загрузки страницы ещё нет, а сессия нужна сразу: она
 * держит состояние, на которое подписан индикатор. Поэтому порт пересылает
 * вызовы движку, как только тот появился, и до этого момента просто молчит.
 * Альтернатива — создавать движок на загрузке страницы, и тогда на iOS он
 * остался бы suspended до первого нажатия, а это ровно тот сбой, который
 * выглядит как «приложение слушает, но не слышно».
 *
 * Единственный источник — камера: руки и есть инструмент (смена постановки:
 * свист и хлопки удалены вместе с микрофонным трактом).
 */
import { createRegistry } from '~/application/registry';
import { loadPitchRange } from '~/application/calibration';
import { createScaleHolder, loadScaleSetting, saveScaleSetting } from '~/application/scaleSnap';
import type { ScaleSetting } from '~/domain/audio/scale';
import { createSession } from '~/application/session';
import {
  exportProfile,
  importProfile,
  loadActiveProfileName,
  loadProfiles,
  saveActiveProfileName,
  saveProfiles,
} from '~/application/profiles';
import { DEFAULT_PARAM_SPECS, createDefaultParamBank } from '~/domain/params/bank';
import type { SoundPort } from '~/domain/params/types';
import { createAudioEngine } from '~/infrastructure/audio/engine';
import type { AudioEngine } from '~/infrastructure/audio/engine';
import { createHud } from '~/presentation/hud';
import { createBindingsEditor } from '~/presentation/bindings';
import { createCelloPanel } from '~/presentation/theremin';
import { createSourceButtons } from '~/presentation/sourceButtons';
import { createIconButton, iconSvg } from '~/presentation/icons';
import { createRecorder } from '~/application/capture';
import { createChordsArp } from '~/application/chordsArp';
import { chordForPosition } from '~/domain/harmony/scaleChords';
import { createScaleToggle } from '~/presentation/scaleToggle';
import { TONE_PRESETS } from '~/presentation/tonePresets';
import { createRadialMenu } from '~/presentation/radialMenu';
import { VIBRATO_OFF_VALUES, VIBRATO_ON_VALUES } from '~/presentation/vibratoToggle';
import { echoValues } from '~/presentation/echoToggle';
import { createStaff } from '~/presentation/staff';
import { createPiano } from '~/presentation/piano';
import { pulseHaptic } from '~/infrastructure/haptics';
import { createFirstHint } from '~/presentation/onboarding';
import { createStage } from '~/presentation/stage';
import { createShell } from '~/presentation/shell';

/** Движок звука: null, пока пользователь не нажал кнопку. */
let engine: AudioEngine | null = null;

/**
 * Порт звука для сессии.
 *
 * `nowMs` до появления движка возвращает 0: событий всё равно нет, а
 * выдумывать время значило бы прятать ошибку.
 */
const port: SoundPort = {
  nowMs: () => engine?.nowMs() ?? 0,
  applyParam: (id, value) => {
    engine?.port.applyParam(id, value);
  },
  playNote: (midi, durationMs, atMs) => {
    engine?.port.playNote(midi, durationMs, atMs);
  },
  playHarmony: (midi, durationMs, atMs) => {
    engine?.port.playHarmony(midi, durationMs, atMs);
  },
  releaseHarmony: () => {
    engine?.port.releaseHarmony();
  },
  releaseBass: () => {
    engine?.port.releaseBass();
  },
  trigger: (action, strength, atMs) => {
    engine?.port.trigger(action, strength, atMs);
    // Тактильное подтверждение удара: пульс синхронен звуку, потому что
    // стоит в том же вызове триггера (M6).
    if (action === 'percussion.hit') pulseHaptic(strength);
  },
  outputLatencyMs: () => engine?.port.outputLatencyMs?.() ?? 0,
};

// Калибровка высоты: если она есть, трекер, шкала оси и параметр голоса
// сужаются вместе. Нет калибровки — штатный диапазон 150…2500 Гц.
const calibrationRange = loadPitchRange();
// Лад («всегда в лад»): холдер читается сессией на каждой применённой
// высоте — переключение действует сразу, без перезапуска источника.
const scaleHolder = createScaleHolder(loadScaleSetting());
const registry = createRegistry();
const params = createDefaultParamBank(calibrationRange === null ? undefined : { pitchRange: calibrationRange });
// Гармония и бас-дрон УБРАНЫ из игры: игрок просил ТОЛЬКО чистый голос
// виолончели — низкий пилообразный дрон на низах звучал гулом и
// «шуршанием», а бас-пульс «метрономом». Модули остались в репозитории
// (createHarmony, createBassDriver) как библиотека сопровождения.
const session = createSession({ registry, port, params, scale: scaleHolder });

/**
 * Восстановить активный профиль: перезагрузка страницы не должна сбрасывать
 * «что на что» (FR-20). Битый или отсутствующий профиль — старт с профилем
 * «Свист» из реестра, а не ошибка.
 */
const activeName = loadActiveProfileName();
const activeProfile = activeName === null
  ? undefined
  : loadProfiles().find((profile) => profile.name === activeName);
if (activeProfile !== undefined) {
  session.setBindings(activeProfile.bindings, activeProfile.actionBindings);
}

/**
 * Сообщение о неудаче, которую пользователь должен увидеть.
 *
 * Отдельный элемент, а не запись в журнал сессии: журнал показывает
 * индикатор, а здесь речь о том, что индикатор вообще не заработал.
 */
const problem = document.createElement('p');
problem.className = 'hud__log';

const showProblem = (message: string): void => {
  problem.textContent = message;
};

/**
 * Разбудить звук.
 *
 * Один и тот же жест для терменвокса и ручных источников: движок создаётся лениво
 * (autoplay policy), и любая кнопка «начать играть» обязана его поднять —
 * иначе источник работает, а порт молчит.
 */
const wakeAudio = (): void => {
  if (engine === null) {
    const created = createAudioEngine();
    if (created === null) {
      showProblem('Браузер не дал запустить звук: Web Audio недоступен.');
      return;
    }
    engine = created;
    // Нейтраль — значения банка по умолчанию. Без этого движок начал бы со
    // своих нулей, а банк — со своих: две разные «тишины», и параметр не
    // смог бы вернуться туда, куда должен.
    for (const spec of DEFAULT_PARAM_SPECS) {
      port.applyParam(spec.id, spec.default);
    }
  }
  // Контекст мог остаться suspended (браузер поднял его не сразу) —
  // просыпаем, не дожидаясь результата: звук нужен сейчас.
  void engine.resume();
};

const hud = createHud({
  session,
  // Статус звука: браузер может не дать контексту звучать без жеста, и
  // человек должен видеть это как подсказку, а не как поломку.
  audioStatus: () => engine?.status() ?? 'suspended',
});

const bindingsEditor = createBindingsEditor({
  session,
  registry,
  params,
  profiles: {
    load: loadProfiles,
    save: saveProfiles,
    active: loadActiveProfileName,
    setActive: saveActiveProfileName,
    exportJson: exportProfile,
    importJson: importProfile,
  },
});

/**
 * Кнопки ручных источников (камера, MIDI): разрешение — отдельное согласие,
 * поэтому старт только по явному жесту (docs/POSTANOVKA.md §10). Список
 * собирается из реестра — новый «ручной» источник появляется сам.
 */
const celloPanel = createCelloPanel({ session, port, onStart: wakeAudio });
/**
 * Аккорды-арпеджио: правая рука по квадрантам кадра выбирает аккорд
 * (внизу-слева тоника, влево-вверх субдоминант, вправо-вниз доминант,
 * вправо-вверх относительный), и арпеджио подыгрывает мелодии голосом
 * гармонии. Включается кнопкой на сцене и пунктом меню.
 */
const chordsArp = createChordsArp({ port });
let chordsOn = false;
const setChords = (on: boolean): void => {
  chordsOn = on;
  chordsArp.setEnabled(on);
};
const chordsToggle = (): boolean => {
  setChords(!chordsOn);
  return chordsOn;
};
session.subscribe(() => {
  if (!chordsOn) return;
  const channels = session.state().channels;
  const x = channels.get('left.x') ?? 0.5;
  const y = channels.get('left.height') ?? 0.5;
  chordsArp.setChord(chordForPosition(x, y, scaleHolder.get()));
});

/**
 * Жест октавы: глубина ЛЕВОЙ руки. Прижал к камере — +1 октава, отдали
 * дальше — −1, средняя зона — обычный этаж. Зоны с гистерезисом: у
 * границы этаж не мигает. Кнопки меню — ручной запас.
 */
const OCTAVE_ZONE_ON = 0.78;
const OCTAVE_ZONE_OFF = 0.66;
const OCTAVE_LOW_ON = 0.22;
const OCTAVE_LOW_OFF = 0.34;
let octaveZone: 0 | 1 | -1 = 0;
session.subscribe(() => {
  const depth = session.state().channels.get('left.depth');
  if (depth === undefined || !Number.isFinite(depth)) return;
  if (octaveZone === 0 && depth > OCTAVE_ZONE_ON) octaveZone = 1;
  else if (octaveZone === 1 && depth < OCTAVE_ZONE_OFF) octaveZone = 0;
  else if (octaveZone === 0 && depth < OCTAVE_LOW_ON) octaveZone = -1;
  else if (octaveZone === -1 && depth > OCTAVE_LOW_OFF) octaveZone = 0;
  if (session.octave() !== octaveZone) session.shiftOctave(octaveZone - session.octave());
});
/**
 * Живой спектр терменвокса: буфер анализатора шины.
 *
 * Анализатор появляется вместе с движком (движок создаётся лениво), и до
 * того момента спектра просто нет — сцена рисует поле без него.
 */
const spectrumBuffer = new Uint8Array(64);
const getSpectrum = (): readonly number[] | null => {
  const analyser = engine?.analyser;
  if (analyser === undefined) return null;
  analyser.getByteFrequencyData(spectrumBuffer);
  // Uint8Array — не массив чисел с точки зрения типа: сцена ждёт обычный
  // список, поэтому отдаём копию без ссылок на переиспользуемый буфер.
  return Array.from(spectrumBuffer);
};

// Ноты: стан и мини-пианино следят за текущей нотой сессии. Перерисовка —
// по публикации состояния (она склеена в кадр), лишних подписок нет.
const staff = createStaff({ getNoteMidi: () => session.state().note?.midi ?? null });
const piano = createPiano({ getNoteMidi: () => session.state().note?.midi ?? null });
session.subscribe(() => {
  staff.render();
  piano.render();
});
const stage = createStage({ session, registry, params, getSpectrum, scale: () => scaleHolder.get(), chords: { toggle: chordsToggle, state: () => chordsOn } });
// Ноты живут на карточке сцены: стан под полем, пианино — в самом низу.
stage.element.append(staff.element, piano.element);

const firstHint = createFirstHint({ session });

/**
 * Управление в одной карточке: подсказка, индикатор, кнопки источников и
 * сообщение о поломке. Разные модули — один блок: человек видит «здесь я
 * играю», а не четыре разных виджета.
 */
const controls = document.createElement('div');
controls.className = 'controls';
// Терменвокс — главный режим на камере, и его кнопка должна быть видна
// сразу, а не в свёрнутом «ещё»: пользователь искал её и не находил.
const scaleToggle = createScaleToggle({ holder: scaleHolder, save: saveScaleSetting });
/**
 * Круговое меню: ВСЕ функции инструмента в одном месте.
 *
 * Просьба игрока: главный экран — визуализация, кнопки не должны её
 * заваливать. Поэтому сюда переехали и источники, и тембровые тумблеры:
 * состояние держат замыкания ниже, а не спрятанные чипы.
 */
const SCALE_CYCLE: readonly ScaleSetting[] = [
  { kind: 'pentatonic', tonic: 0 },
  { kind: 'chromatic', tonic: 0 },
  { kind: 'free', tonic: 0 },
];
let vibratoOn = false;
let echoOn = false;
let presetIndex = -1;
const radialMenu = createRadialMenu({
  title: 'Меню инструмента',
  items: [
    {
      icon: 'camera',
      label: 'Камера',
      active: () => (session.state().sources.get('camera') ?? false),
      action: () => {
        if (session.state().sources.get('camera') ?? false) {
          session.stopSource('camera');
          return;
        }
        wakeAudio();
        void session.startSource('camera');
      },
    },
    {
      icon: 'arp',
      label: 'Аккорды',
      active: () => chordsOn,
      action: () => setChords(!chordsOn),
    },
    {
      icon: 'expand',
      label: 'Октава +1',
      active: () => session.octave() > 0,
      action: () => session.shiftOctave(1),
    },
    {
      icon: 'shrink',
      label: 'Октава −1',
      active: () => session.octave() < 0,
      action: () => session.shiftOctave(-1),
    },
    {
      icon: 'vibrato',
      label: 'Вибрато',
      active: () => vibratoOn,
      action: () => {
        vibratoOn = !vibratoOn;
        const values = vibratoOn ? VIBRATO_ON_VALUES : VIBRATO_OFF_VALUES;
        for (const [id, value] of Object.entries(values)) port.applyParam(id, value);
      },
    },
    {
      icon: 'echo',
      label: 'Эхо',
      active: () => echoOn,
      action: () => {
        echoOn = !echoOn;
        for (const [id, value] of Object.entries(echoValues(echoOn))) {
          port.applyParam(id, value);
        }
      },
    },
    {
      icon: 'theremin',
      label: 'Тембр',
      active: () => presetIndex >= 0,
      action: () => {
        presetIndex = (presetIndex + 1) % TONE_PRESETS.length;
        const preset = TONE_PRESETS[presetIndex];
        if (preset === undefined) return;
        for (const [id, value] of Object.entries(preset.values)) port.applyParam(id, value);
      },
    },
    {
      icon: 'scale',
      label: 'Лад',
      active: () => scaleHolder.get().kind !== 'free',
      action: () => {
        const current = scaleHolder.get().kind;
        const index = SCALE_CYCLE.findIndex((setting) => setting.kind === current);
        const next = SCALE_CYCLE[(index + 1) % SCALE_CYCLE.length];
        if (next === undefined) return;
        const setting = { kind: next.kind, tonic: scaleHolder.get().tonic };
        scaleHolder.set(setting);
        saveScaleSetting(setting);
        scaleToggle.refresh();
      },
    },
    {
      icon: 'play',
      label: 'Луп',
      active: () => {
        const rhythm = session.state().rhythm;
        return rhythm.recording && rhythm.pattern.cycleMs <= 0;
      },
      action: () => {
        const rhythm = session.state().rhythm;
        if (rhythm.recording && rhythm.pattern.cycleMs <= 0) {
          session.finishRecording();
          return;
        }
        session.clearLoop();
        session.setRecording(true);
      },
    },
    { icon: 'shrink', label: '×2 короче', action: () => session.setCycleLength(0.5) },
    { icon: 'expand', label: '×2 длиннее', action: () => session.setCycleLength(2) },
    { icon: 'clear', label: 'Очистить', action: () => session.clearLoop() },
  ],
});

/**
 * Кнопки ручных источников: камера и MIDI стартуют по кнопке, и перед
 * запуском ОБЯЗАНЫ разбудить звук — источник в несуществующий движок
 * молчит («камера работает, а тихо»).
 */
const sourceButtons = createSourceButtons({ session, registry, onStart: wakeAudio });
// Рекордер данных: журнал кадров рук для разбора «что видит система».
const recorder = createRecorder();
session.subscribe((state) => {
  recorder.sample(port.nowMs(), state.channels, state.note?.midi ?? null);
});

/**
 * Главная кнопка «Включить»: звук и камера одним жестом. Один вход в
 * инструмент — одна заметная кнопка; смычок-режим включается иконкой
 * смычка рядом.
 */
const startButton = createIconButton({
  icon: 'play',
  title: 'Включить: звук и камера',
  onClick: () => {
    const cameraOn = session.state().sources.get('camera') ?? false;
    if (cameraOn) {
      session.stopSource('camera');
      return;
    }
    wakeAudio();
    void session.startSource('camera');
  },
});
session.subscribe((state) => {
  const cameraOn = state.sources.get('camera') ?? false;
  startButton.innerHTML = iconSvg(cameraOn ? 'stop' : 'play');
  startButton.title = cameraOn
    ? 'Выключить камеру (звук остаётся)'
    : 'Включить: звук и камера';
  startButton.setAttribute('aria-label', startButton.title);
});

/**
 * Кнопка записи данных: 10 секунд кадров рук скачиваются файлом — игрок
 * присылает журнал, и по ЧИСЛАМ видно, что видит система и где пороги.
 */
const dataButton = createIconButton({
  icon: 'data',
  title: 'Записать 10 с данных рук (скачается JSON)',
  onClick: () => {
    recorder.start(session.state().mode === 'listening' ? port.nowMs() : 0);
    window.setTimeout(() => {
      recorder.stop();
      const blob = new Blob([recorder.exportJson()], { type: 'application/json' });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = 'theremain-hands.json';
      link.click();
      URL.revokeObjectURL(link.href);
    }, 10000);
  },
});
// На экране остаётся только игра: подсказка, индикатор, старт и сцена.
// Все функции — в круговом меню; диагностика, MIDI и смычок — в «ещё».
controls.append(startButton, hud.element, firstHint.element, problem);

/**
 * Экран: СЦЕНА — главное (визуализация рук и звука), под ней старт.
 * 3D-руки по умолчанию спрятаны (сырой видео-слой, включается из меню),
 * привязки, MIDI и диагностика — под спокойным «ещё».
 */
const shell = createShell({
  title: 'Терм-вокс',
  lede: 'Руки перед камерой ведут высоту и громкость. Щипок — ритм. Лад держит строй.',
  sections: [
    // Кнопка включения — САМЫЙ верх: без неё страница мертва, а она была
    // под скроллом (просьба игрока: «кнопка включения наверху»).
    { element: controls },
    { title: 'Сцена', element: stage.element },
    // Лад — прямо на экране: пентатоника и прочие тональности
    // переключаются чипами, не из меню (просьба игрока).
    { title: 'Лад', element: scaleToggle.element },
  ],
  more: {
    summary: 'ещё: привязки, MIDI и диагностика',
    elements: [bindingsEditor.element, sourceButtons.element, celloPanel.element, dataButton],
  },
});

const root = document.querySelector<HTMLElement>('#app');

if (root !== null) {
  root.append(shell.element);
  // Меню живёт поверх всего окна: fixed-позиция не зависит от каркаса.
  root.append(radialMenu.element);
} else {
  showProblem('Страница сломана: нет #app, приложению некуда встать.');
}

/**
 * Service worker: офлайн-режим (FR-10). Навигация — network-first (деплой
 * не должен вечно отдавать старый index), хешированные ассеты —
 * cache-first: имя с хешем меняется вместе с содержимым.
 */
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {
    /* офлайн-режим не завёлся — приложение всё равно работает */
  });
}
