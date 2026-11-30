/**
 * Захват микрофона на главном потоке: getUserMedia → анализатор → воркер.
 *
 * Что здесь и почему
 * -------------------
 * 1. `getUserMedia` — с выключенной браузерной обработкой: AGC выравнивает
 *    громкость, шумоподавление режет верхний регистр, эхоподавление убирает
 *    то, что приложение должно слышать само. С ними свист превращается в
 *    ровный «псевдо-тон» без динамики, и высоту по нему не отличить от
 *    шума.
 * 2. Два `AnalyserNode` — по одному на задачу, и это не избыточность:
 *    окно признаков (уровень, спектр, удары) — 2048 отсчёта, окно высоты —
 *    1024. Задержка высоты — это FR-01 (60 мс), и каждое лишнее окно в неё
 *    входит целиком; спектральным признакам задержка не важна, зато им важна
 *    ширина бина (21.5 Гц при 2048 против 43 Гц при 1024), а по ней удары
 *    сортируются на kick/snare/hat.
 * 3. Воркер детекции высоты — MPM на 1024 отсчётах занимает единицы
 *    миллисекунд; на главном потоке это конкурировало бы с планированием
 *    звука. Буфер уходит в воркер без копирования (Transferable).
 *
 * Время кадра — `AudioContext.currentTime * 1000`, то есть миллисекунды
 * аудио-часов сценария. `performance.now()` здесь не годится: квантование
 * по сетке поплывёт относительно звука.
 *
 * Чего здесь нет: нот, параметров и сетки. Захват только измеряет; что с
 * измерениями делать — решают привязки.
 */

import type { LevelFrame, PitchFrame } from '~/domain/audio/types';
import { DEFAULT_CLARITY_GATE } from '~/domain/audio/tune';

import {
  ensureAudioContextRunning,
  ensureMicAudioContext,
} from './micAudioContext';
import type { PitchRequest, PitchResponse } from './pitchCore';

/**
 * Окно анализатора признаков (уровень, спектр, удары), отсчётов.
 *
 * Признакам задержка не важна — удар длится десятки миллисекунд, и промедление
 * на кадр (16.7 мс) тут ничего не решает. Зато им важна ширина бина: при 2048
 * отсчётах и 44.1 кГц бин — 21.5 Гц, и по спектро-центроиду удары надёжно
 * делятся на kick/snare/hat. При 1024 бин был бы 43 Гц — вдвое грубее
 * (ошибка квантования центроида ±10.8 Гц вместо ±21.5 Гц), и удар у самой
 * границы классификации (200 Гц и 2000 Гц) стал бы неразличим с ударом
 * «через биновый интервал». Поэтому признаки живут на своём, широком окне.
 *
 * Имя — `FEATURE_FFT_SIZE`, а не `DEFAULT_FFT_SIZE`: в соседнем модуле
 * (`pitchCore.ts`) есть одноимённая константа с ДРУГИМ значением (1024, окно
 * высоты), и одинаковые имена в двух модулях инфраструктуры — это ловушка для
 * импорта: ошибка в пути даёт подмену окна вдвое без всякой ошибки в коде.
 */
export const FEATURE_FFT_SIZE = 2048;

/**
 * Окно анализатора высоты, отсчётов.
 *
 * Окно — это нижняя граница задержки высоты: пока новый тон не заполнил
 * окно, детектор честно отвечает основным тоном СМЕСИ старого и нового
 * (у 440 и 660 Гц — 220 Гц). При 2048 отсчётах окно — 46 мс, и на
 * «смене высоты» приложение отвечало голосом через 130–170 мс вместо
 * требуемых FR-01 шестидесяти.
 *
 * 1024 отсчёта — 23 мс при 44.1 кГц. Нижний тон (150 Гц) в такое окно
 * укладывается тремя с половиной периодами — MPM такое окно держит, а
 * устойчивость индикатора обеспечивают не окно, а медиана по 5 кадрам и
 * фильтр 1 € поверх неё.
 *
 * Именно поэтому нужен отдельный анализатор, а не один широкий: у
 * `AnalyserNode` окно одно на узел, и чтение более короткого буфера из
 * широкого анализатора отдаёт САМЫЕ СТАРЫЕ отсчёты окна, а не свежие — то
 * есть ровно те, которые для высоты не нужны.
 */
export const PITCH_FFT_SIZE = 1024;

/**
 * Граница «верха» спектра: выше 4 кГц — шум и дыхание, а не свист.
 */
const HIGH_FREQ_THRESHOLD_HZ = 4000;

/**
 * Абсолютный порог шума спектра, дБ.
 *
 * Анализатор отдаёт уровни в дБ, и «пол» FFT (округление, шум квантования)
 * лежит около −100 дБ. Если считать этот пол амплитудой, он распределён
 * равномерно по всему диапазону и тянет центроид к середине Найквиста: удар
 * читается как snare, а не как kick.
 */
const SPECTRUM_FLOOR_DB = -90;

/**
 * Динамический диапазон спектра, дБ.
 *
 * Тише пика на столько — шум, а не сигнал. Порог относительный, потому что
 * абсолютный «пол тишины» зависит от громкости: при шёпоте тот же −90 дБ —
 * это уже сигнал, и жёсткий порог съел бы его целиком.
 */
const SPECTRUM_DYNAMIC_RANGE_DB = 60;

/**
 * Сколько кадр высоты может ждать своего часа.
 *
 * Воркер отвечает за единицы миллисекунд, а кадры идут раз в 16–33 мс, так
 * что нормальный ответ приходит на следующем же кадре. Если воркер
 * подвис, «старая» высота должна исчезнуть, а не висеть на оси вечно.
 */
const PITCH_FRAME_MAX_AGE_MS = 100;

/**
 * Минимальный интервал между кадрами анализа, мс.
 *
 * `requestAnimationFrame` — источник кадров по умолчанию, но он молчит в
 * фоновой вкладке и подтормаживается при тяжёлой отрисовке, а детектору
 * ударов нужен ровный поток: на 30 Гц вместо 60 шестнадцатые начинают
 * теряться (см. §8.2 постановки). Поэтому рядом с кадрами браузера идёт
 * страховочный таймер, и он срабатывает, только если кадров давно не было.
 *
 * Честная оговорка: браузер душит таймеры в фоновой вкладке (до ~1 Гц, а
 * после пяти минут — до 1 Гц в минуту), и обойти это из веб-страницы нельзя.
 * Поэтому 25 мс — верхняя граница, а не гарантия.
 */
const ANALYSIS_MIN_INTERVAL_MS = 25;

/**
 * Пора ли снимать кадр.
 *
 * Отдельная чистая функция — чтобы правило «страховка не дублирует кадры
 * браузера» можно было проверить без браузера.
 *
 * `lastTickAtMs === null` — предыдущего кадра не было: кадр снять надо.
 */
export const shouldSample = (
  lastTickAtMs: number | null,
  nowMs: number,
  minIntervalMs: number = ANALYSIS_MIN_INTERVAL_MS,
): boolean => {
  if (lastTickAtMs === null) return true;
  if (!Number.isFinite(nowMs) || !Number.isFinite(lastTickAtMs)) return true;
  return nowMs - lastTickAtMs >= minIntervalMs;
};

/**
 * Ограничения микрофона.
 *
 * Браузерная обработка выключена целиком: AGC съедает динамику свиста,
 * шумоподавление вырезает верхний регистр, а эхоподавление убирает звук,
 * который приложение обязано слышать. `channelCount: 1` — MPM работает с
 * монофонным сигналом, а многоканальный вход только раздувает данные.
 */
const MIC_CONSTRAINTS: MediaStreamConstraints = {
  audio: {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    channelCount: 1,
  },
  video: false,
};

export type MicCaptureOptions = {
  /**
   * Окно анализатора признаков: уровень, спектр, удары.
   *
   * По умолчанию 2048: признакам нужна ширина бина, а не задержка.
   */
  readonly fftSize?: number;
  /**
   * Окно анализатора высоты: только то, что уходит в воркер детекции.
   *
   * По умолчанию 1024: высота — критический путь FR-01, и окно входит в
   * задержку целиком.
   */
  readonly pitchFftSize?: number;
  readonly clarityThreshold?: number;
  /**
   * Уровень, яркость, дыхание, удары: снимаются на кадре браузера.
   *
   * Им нужна ровная частота, а не минимальная задержка: удар длится
   * десятки миллисекунд, и промедление на кадр (16.7 мс) тут ничего не решает.
   */
  readonly onLevel: (level: LevelFrame) => void;
  /**
   * Высота: приходит из воркера и отдаётся СРАЗУ.
   *
   * Раньше ответ воркера ждал следующего кадра браузера — это добавляло к
   * задержке высоты до 16.7 мс, и FR-01 (60 мс) с этим не укладывался.
   * Ответ воркера — это уже измерение, ждать ему нечего.
   */
  readonly onPitch: (pitch: PitchFrame) => void;
  readonly onError?: (message: string) => void;
};

export type MicCaptureHandle = {
  readonly stop: () => void;
  /**
   * Время микрофонного контекста, мс.
   *
   * У захвата свой аудио-контекст и своя нулевая точка: чтобы сравнивать
   * «звук приложения» с услышанным ударом, нужен перевод между часами
   * контекста микрофона и часами воспроизведения.
   */
  readonly nowMs: () => number;
};

/**
 * RMS сигнала.
 *
 * Считается на главном потоке: детектору ударов уровень нужен сразу, а
 * ждать ответа воркера нельзя — удар длится десятки миллисекунд.
 */
export const computeRms = (buffer: Float32Array): number => {
  // Пустой буфер — это «сигнала нет», а не 0/0: без этой проверки RMS
  // становится NaN, и NaN уезжает в параметр как «испорченный» звук.
  if (buffer.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < buffer.length; i += 1) {
    const sample = buffer[i] ?? 0;
    sum += sample * sample;
  }
  return Math.sqrt(sum / buffer.length);
};

/**
 * Порог, ниже которого бины считаются нулевой амплитудой.
 *
 * Считается от пика: «пол» FFT не имеет абсолютного уровня, он всегда на
 * 60+ дБ ниже сигнала, поэтому и отсекается относительно пика.
 */
const spectrumThresholdDb = (frequencyDataDb: Float32Array): number => {
  let peakDb = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < frequencyDataDb.length; i += 1) {
    const db = frequencyDataDb[i] ?? Number.NEGATIVE_INFINITY;
    if (db > peakDb) peakDb = db;
  }
  if (!Number.isFinite(peakDb)) return SPECTRUM_FLOOR_DB;
  return Math.max(SPECTRUM_FLOOR_DB, peakDb - SPECTRUM_DYNAMIC_RANGE_DB);
};

/**
 * Линейная амплитуда бина из его уровня в дБ.
 *
 * `10^(дБ/20)` — обратное преобразование к децибелам по амплитуде. Без
 * него «дБ» пришлось бы считать линейной величиной: −45 дБ выглядели бы
 * почти так же громко, как −5 дБ, и верхний регистр тянул бы наравне с
 * нижним (а в дБ-шкале разница 40 дБ — это разница в 100 раз по энергии).
 */
const dbToAmplitude = (db: number): number => 10 ** (db / 20);

/**
 * Спектральный центроид в Гц: «центр тяжести» спектра.
 *
 * По нему удар сортируется на kick/snare/hat: у барабана низ тяжёлый, у
 * тарелки — верхний регистр. Считается по амплитудам (не по энергиям):
 * центроид — это средняя взвешенная частота, а не средний квадрат.
 *
 * На входе — уровни бинов в дБ (`getFloatFrequencyData`); амплитуды
 * считаются из них, а бины ниже порога шума отбрасываются.
 */
export const computeCentroidHz = (
  frequencyDataDb: Float32Array,
  sampleRate: number,
  fftSize: number,
): number => {
  if (sampleRate <= 0 || fftSize <= 0) return 0;
  const binWidthHz = sampleRate / fftSize;
  const thresholdDb = spectrumThresholdDb(frequencyDataDb);
  let weighted = 0;
  let total = 0;
  for (let i = 0; i < frequencyDataDb.length; i += 1) {
    const db = frequencyDataDb[i] ?? Number.NEGATIVE_INFINITY;
    if (db <= thresholdDb) continue;
    const magnitude = dbToAmplitude(db);
    weighted += i * binWidthHz * magnitude;
    total += magnitude;
  }
  if (total <= 0) return 0;
  return weighted / total;
};

/**
 * Доля энергии спектра выше ~4 кГц (0…1).
 *
 * Свист даёт мало верхних частот, вдох и шорох — много. Это и есть признак
 * «дыхания». Энергия считается как квадрат амплитуды: доля энергии —
 * величина квадратичная, и в дБ-шкале она не сходится.
 */
export const computeHighFreqRatio = (
  frequencyDataDb: Float32Array,
  sampleRate: number,
  fftSize: number,
): number => {
  if (sampleRate <= 0 || fftSize <= 0) return 0;
  const binWidthHz = sampleRate / fftSize;
  const thresholdDb = spectrumThresholdDb(frequencyDataDb);
  let high = 0;
  let total = 0;
  for (let i = 0; i < frequencyDataDb.length; i += 1) {
    const db = frequencyDataDb[i] ?? Number.NEGATIVE_INFINITY;
    if (db <= thresholdDb) continue;
    const magnitude = dbToAmplitude(db);
    const energy = magnitude * magnitude;
    total += energy;
    if (i * binWidthHz >= HIGH_FREQ_THRESHOLD_HZ) high += energy;
  }
  if (total <= 0) return 0;
  return high / total;
};

/**
 * Запустить захват микрофона.
 *
 * Возвращает ручку управления; `stop()` убирает всё: дорожки микрофона,
 * узлы графа, воркер, кадры RAF и аудио-контекст (контекст микрофона —
 * наш, выходной контекст приложения он не трогает).
 */
export const startMicCapture = async (
  options: MicCaptureOptions,
): Promise<MicCaptureHandle> => {
  const fftSize = options.fftSize ?? FEATURE_FFT_SIZE;
  const pitchFftSize = options.pitchFftSize ?? PITCH_FFT_SIZE;
  const clarityThreshold = options.clarityThreshold ?? DEFAULT_CLARITY_GATE;

  // Контекст забираем ДО первого await: к этому моменту он уже создан и
  // запущен внутри действия пользователя (см. `micAudioContext`). Создать
  // его здесь, после `await getUserMedia`, на iOS уже бесполезно — жест к
  // тому моменту мёртв, и контекст останется suspended навсегда.
  // `ensureMicAudioContext` берёт запасной, если он есть, и создаёт свой —
  // иначе «запас» и «тот, кто забрал» разъедутся по разным веткам кода.
  const ctx = ensureMicAudioContext();
  if (ctx === null) {
    throw new Error('браузер не дал создать аудио-контекст — микрофон недоступен');
  }

  let stream: MediaStream | null = null;
  let source: MediaStreamAudioSourceNode | null = null;
  let featureAnalyser: AnalyserNode | null = null;
  let pitchAnalyser: AnalyserNode | null = null;
  let worker: Worker | null = null;
  let rafId: number | null = null;
  let backstopId: ReturnType<typeof setInterval> | null = null;
  let lastTickAtMs: number | null = null;
  let stopped = false;

  /**
   * Убрать всё, что держит захват.
   *
   * Порядок важен: сначала кадры и воркер (иначе прилетает ответ на уже
   * убитый воркер), потом узлы графа, потом дорожки микрофона — иначе у
   * пользователя горит индикатор микрофона при уже мёртвом захвате.
   */
  const teardown = (): void => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (backstopId !== null) {
      clearInterval(backstopId);
      backstopId = null;
    }
    if (worker !== null) {
      worker.onmessage = null;
      worker.terminate();
      worker = null;
    }
    if (source !== null) {
      try {
        source.disconnect();
      } catch {
        /* уже отключён */
      }
      source = null;
    }
    if (featureAnalyser !== null) {
      try {
        featureAnalyser.disconnect();
      } catch {
        /* уже отключён */
      }
      featureAnalyser = null;
    }
    if (pitchAnalyser !== null) {
      try {
        pitchAnalyser.disconnect();
      } catch {
        /* уже отключён */
      }
      pitchAnalyser = null;
    }
    if (stream !== null) {
      for (const track of stream.getTracks()) track.stop();
      stream = null;
    }
    void ctx.close().catch(() => {
      /* уже закрыт */
    });
  };

  try {
    if (typeof navigator === 'undefined' || typeof navigator.mediaDevices?.getUserMedia !== 'function') {
      throw new Error('браузер не даёт доступ к микрофону (нет getUserMedia)');
    }
    stream = await navigator.mediaDevices.getUserMedia(MIC_CONSTRAINTS);

    if (!(await ensureAudioContextRunning(ctx))) {
      throw new Error(
        'браузер не запустил аудио-контекст (iOS требует запуска из касания) — микрофон не слышно',
      );
    }

    source = ctx.createMediaStreamSource(stream);

    // Два анализатора: у каждого своё окно. Один широкий узел на обе задачи
    // не годится — тогда либо высота получит 46 мс окна (FR-01 не выполняется),
    // либо признаки получат 23 мс и вдвое грубый бин (удары сортируются
    // хуже). Оба узла намеренно НЕ подключаются к ctx.destination: иначе звук
    // из колонок вернётся в микрофон и приложение услышит сам себя.
    featureAnalyser = ctx.createAnalyser();
    featureAnalyser.fftSize = fftSize;
    pitchAnalyser = ctx.createAnalyser();
    pitchAnalyser.fftSize = pitchFftSize;
    source.connect(featureAnalyser);
    source.connect(pitchAnalyser);

    const sampleRate = ctx.sampleRate;

    worker = new Worker(new URL('./pitchWorker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (event: MessageEvent<PitchResponse>): void => {
      const data = event.data;
      if (data.type === 'frame') {
        // Ответ отдаём сразу, не дожидаясь кадра браузера: измерение уже
        // получено, и каждая миллисекунда ожидания — это миллисекунды
        // задержки FR-01.
        const pitch: PitchFrame = {
          hz: data.hz,
          clarity: data.clarity,
          rms: data.rms,
          timestampMs: data.timestampMs,
        };
        // Протухший кадр — это «высоты нет»: воркер завис, и держать на оси
        // его последний ответ вечно нельзя (иначе параметры застынут).
        const ageMs = ctx.currentTime * 1000 - pitch.timestampMs;
        if (ageMs <= PITCH_FRAME_MAX_AGE_MS) {
          options.onPitch(pitch);
        } else {
          options.onPitch({ hz: null, clarity: 0, rms: 0, timestampMs: ctx.currentTime * 1000 });
        }
      } else if (data.type === 'error') {
        options.onError?.(data.message);
      }
    };
    const configure: PitchRequest = {
      type: 'configure',
      // Детектор работает по окну ВЫСОТЫ, а не по окну признаков: у воркера
      // свой буфер, и его размер задаёт и задержку детекции, и её точность.
      fftSize: pitchFftSize,
      sampleRate,
      clarityThreshold,
    };
    worker.postMessage(configure);

    const featureTimeBuffer = new Float32Array(fftSize);
    const pitchTimeBuffer = new Float32Array(pitchFftSize);
    // Спектр берём в дБ (`getFloatFrequencyData`), а не в байтах: байты
    // `getByteFrequencyData` — это нормализованная позиция в шкале
    // [minDecibels…maxDecibels], то есть 70 дБ, растянутые в 0…1. В таком
    // виде −45 дБ и −5 дБ отличаются вдвое, хотя по энергии — в сто раз.
    const frequencyBuffer = new Float32Array(featureAnalyser.frequencyBinCount);

    /** Снять кадр уровня и отдать его потребителю. */
    const sample = (): void => {
      if (stopped || featureAnalyser === null || pitchAnalyser === null) return;

      // Ошибка одного кадра не должна убивать поток кадров. Раньше исключение
      // из `sample()` вылетало наружу, и цепочка `requestAnimationFrame`
      // обрывалась навсегда: дальше не шёл ни уровень, ни удар, а страховочный
      // таймер продолжал сыпать необработанные ошибки в консоль. Отказ такой
      // трудно заметить — особенно сейчас, когда высота уходит в воркер до
      // тяжёлого расчёта спектра и потому переживает сбой уровня.
      try {
        // Высоту читаем и отдаём в воркер ПЕРВОЙ: она на критическом пути
        // FR-01, и всё, что происходит между чтением буфера и отдачей кадра, —
        // это миллисекунды задержки. Воркер считает высоту параллельно с тем, как
        // главный поток считает признаки, поэтому тяжёлый расчёт спектра (2048
        // отсчёта) не стоит между буфером и детектором.
        pitchAnalyser.getFloatTimeDomainData(pitchTimeBuffer);
        const timestampMs = ctx.currentTime * 1000;
        lastTickAtMs = timestampMs;

        if (worker !== null) {
          // Копия для передачи: оригинал остаётся на главном потоке (по нему
          // же посчитан RMS), а копия уходит в воркер без копирования.
          const transfer = new Float32Array(pitchTimeBuffer);
          try {
            worker.postMessage(
              {
                type: 'sample',
                buffer: transfer,
                sampleRate,
                timestampMs,
              } satisfies PitchRequest,
              [transfer.buffer as ArrayBuffer],
            );
          } catch {
            /* буфер куда-то уже ушёл — кадр пропускаем, захват не роняем */
          }
        }

        // Признакам задержка не важна: удар длится десятки миллисекунд.
        featureAnalyser.getFloatTimeDomainData(featureTimeBuffer);
        // Уровень считаем по КОРОТКОМУ окну (буфер высоты, 1024 отсчёта —
        // 23 мс), а не по широкому (46 мс). Разница для ровного звука нулевая,
        // а для короткого транзиента — три дБ: восемь миллисекунд хлопка в
        // окне 46 мс занимают пятую часть окна, и RMS от размазанного
        // удара теряет столько же. Мягкий хлопок опускался под порог
        // «фон + 3 дБ» и не доходил до детектора, пока гулкий стук
        // проходил. Спектр при этом остаётся на широком окне: там важна
        // ширина бина (21.5 Гц), по ней удары делятся на kick/snare/hat.
        const rms = computeRms(pitchTimeBuffer);
        featureAnalyser.getFloatFrequencyData(frequencyBuffer);

        const level: LevelFrame = {
          rms,
          centroidHz: computeCentroidHz(frequencyBuffer, sampleRate, fftSize),
          highFreqRatio: computeHighFreqRatio(frequencyBuffer, sampleRate, fftSize),
          timestampMs,
        };

        options.onLevel(level);
      } catch (err) {
        options.onError?.(err instanceof Error ? err.message : String(err));
      }
    };

    /** Кадр браузера: снять кадр и попросить следующий. */
    const tick = (): void => {
      sample();
      rafId = requestAnimationFrame(tick);
    };

    /**
     * Страховочный кадр: снять, только если с прошлого прошло не меньше
     * `ANALYSIS_MIN_INTERVAL_MS`.
     *
     * Так страховка не дублирует кадры браузера (на 60-Гц экране интервал
     * между кадрами меньше порога, и таймер молчит), но подхватывает случай,
     * когда кадров долго нет: фоновая вкладка, тяжёлая отрисовка, экран 30 Гц.
     */
    const tickIfStale = (): void => {
      if (stopped || featureAnalyser === null || pitchAnalyser === null) return;
      const nowMs = ctx.currentTime * 1000;
      if (!shouldSample(lastTickAtMs, nowMs)) return;
      sample();
    };

    rafId = requestAnimationFrame(tick);
    backstopId = setInterval(tickIfStale, ANALYSIS_MIN_INTERVAL_MS);
  } catch (err) {
    teardown();
    throw err;
  }

  return {
    stop: (): void => {
      if (stopped) return;
      stopped = true;
      teardown();
    },
    nowMs: (): number => ctx.currentTime * 1000,
  };
};
