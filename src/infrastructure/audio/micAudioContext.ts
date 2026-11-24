/**
 * Аудио-контекст микрофона: создание, «запас» и честная проверка состояния.
 *
 * Почему контекст микрофона создаётся синхронно
 * ----------------------------------------------
 * WebKit (и iOS Safari, и Chrome для iOS) не запускает `AudioContext`,
 * созданный вне жеста пользователя: контекст остаётся `suspended`, а
 * `resume()` разрешён только пока живёт то самое короткое «пользовательское
 * возбуждение». Жест не переживает `await`: `getUserMedia()` разрешается
 * позже, уже после показа запроса разрешения, и к этому моменту жеста
 * больше нет.
 *
 * Отсюда тихая поломка без единой ошибки: контекст suspended → анализатор
 * отдаёт нули → приложение выглядит слушающим, но не слышит. Поэтому
 * контекст создаётся и запускается СИНХРОННО внутри обработчика действия
 * пользователя (см. `primeMicAudioContext`), а захват потом забирает его
 * готовым (`takeMicAudioContext`).
 *
 * Почему отдельный контекст
 * -------------------------
 * Микрофонный контекст — не тот же, что контекст воспроизведения: он никогда
 * не подключается к `destination`. Иначе звук из колонок возвращается в
 * микрофон (петля) и приложение «слушает» сам себя.
 *
 * Кто владеет контекстом
 * ----------------------
 * Забравший контекст (`take`) становится его владельцем и закрывает его сам.
 * Запас, который никто не забрал, закрывается следующим `prime` — иначе
 * контекст жил бы до конца страницы.
 */

/** Конструктор AudioContext с учётом устаревшего префикса WebKit. */
const audioContextCtor = (): typeof AudioContext | null => {
  if (typeof AudioContext !== 'undefined') return AudioContext;
  const legacy = (globalThis as unknown as {
    readonly webkitAudioContext?: typeof AudioContext;
  }).webkitAudioContext;
  return legacy ?? null;
};

/** Запасной контекст и признак «его уже забрали». */
type PrimedContext = {
  readonly ctx: AudioContext;
  taken: boolean;
};

let primed: PrimedContext | null = null;

/**
 * Честная проверка: контекст действительно обрабатывает звук?
 *
 * `state === 'running'` — единственный честный ответ на вопрос «будет ли
 * контекст отдавать отсчёты»: suspended-контекст подсовывает анализатору
 * массив нулей.
 */
export const isAudioContextRunning = (ctx: AudioContext): boolean =>
  ctx.state === 'running';

/**
 * Создать контекст микрофона и попытаться его запустить.
 *
 * Вызывать СИНХРОННО из обработчика действия пользователя. Создания
 * контекста достаточно на WebKit (конструктор стартует контекст, пока жив
 * жест), `resume()` — страховка для браузеров, которые поднимают контекст
 * suspended.
 */
export const createMicAudioContext = (): AudioContext | null => {
  const Ctor = audioContextCtor();
  if (Ctor === null) return null;
  let ctx: AudioContext;
  try {
    ctx = new Ctor({ latencyHint: 'interactive' });
  } catch {
    return null;
  }
  if (ctx.state === 'suspended') {
    void ctx.resume().catch(() => {
      /* жест мог закончиться — об этом сообщит вызывающий */
    });
  }
  return ctx;
};

/**
 * Подготовить запасной контекст микрофона.
 *
 * Звать из обработчика действия пользователя, синхронно. Можно звать
 * каждый раз: предыдущий невостребованный запас закрывается, поэтому
 * незабранных контекстов в системе не бывает больше одного.
 */
export const primeMicAudioContext = (): void => {
  discardPrimedMicAudioContext();
  const ctx = createMicAudioContext();
  if (ctx === null) return;
  primed = { ctx, taken: false };
};

/**
 * Забрать запасной контекст, если он есть.
 *
 * Забравший становится владельцем и обязан закрыть контекст сам. Если
 * запаса нет — null: вызывающий создаст свой (но тогда он, скорее всего,
 * окажется вне жеста и останется suspended).
 */
export const takeMicAudioContext = (): AudioContext | null => {
  if (primed === null) return null;
  const taken = primed;
  primed = null;
  taken.taken = true;
  return taken.ctx;
};

/**
 * Контекст, который должен использовать путь микрофона: запасной, если он
 * есть, иначе новый.
 *
 * Запасной важнее свежего: свежий контекст на iOS может остаться
 * suspended, а запасной уже запущен внутри жеста.
 */
export const ensureMicAudioContext = (): AudioContext | null => {
  const taken = takeMicAudioContext();
  if (taken !== null) return taken;
  return createMicAudioContext();
};

/**
 * Выбросить незабранный запасной контекст.
 *
 * Нужен там, где разрешение не выдали: контекст создали, но звук никто
 * не забрал — закрываем, чтобы не держать ресурс.
 */
export const discardPrimedMicAudioContext = (): void => {
  if (primed === null || primed.taken) return;
  const ctx = primed.ctx;
  primed = null;
  void ctx.close().catch(() => {
    /* уже закрыт */
  });
};

/**
 * Дождаться, пока контекст действительно запустится.
 *
 * `resume()` асинхронен: состояние переключается на следующем микротаске,
 * поэтому синхронная проверка сразу после вызова всё ещё скажет
 * «suspended». Только ожидание отличает «запускается» от «отказано».
 */
export const ensureAudioContextRunning = async (
  ctx: AudioContext,
): Promise<boolean> => {
  if (isAudioContextRunning(ctx)) return true;
  try {
    await ctx.resume();
  } catch {
    /* не разрешено — решает вызывающий */
  }
  return isAudioContextRunning(ctx);
};
