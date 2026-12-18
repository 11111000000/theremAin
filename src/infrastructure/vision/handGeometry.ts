/**
 * Геометрия руки: landmarks MediaPipe → музыкальные измерения.
 *
 * Чистые функции без Web API: на входе точки, на выходе числа 0…1. Так
 * вся математика («что такое высота ладони») проверяется тестами на
 * синтетических руках, а адаптер остаётся тонкой обёрткой над камерой.
 *
 * Почему 2D, а не z: глубина у MediaPipe шумнее самих координат кадра, и
 * «глубина ладони» честнее меряется видимый размер кисти — ближе рука,
 * крупнее кисть. z используется только как tie-breaker, по сути — не
 * используется вовсе.
 */

/** Точка landmark: доли кадра (x, y) и условная глубина (z). */
export type HandPoint = {
  readonly x: number;
  readonly y: number;
  readonly z: number;
};

/** Измерения одной руки: всё в шкале 0…1. */
export type HandMeasurements = {
  /** Высота ладони: 0 — рука внизу кадра, 1 — вверху. */
  readonly height: number;
  /** Центр ладони по горизонтали: 0 — левый край кадра, 1 — правый. */
  readonly palmX: number;
  /**
   * X кончика указательного пальца, доли кадра.
   *
   * Вибрато виолончелиста — качание ПАЛЬЦА по струне, и в кадре (пальцы
   * вверх) кончик качается ГОРИЗОНТАЛЬНО, а не по вертикали. Поэтому ось
   * снимается с X кончика: указательный палец — самый частый «вибрирующий»,
   * и его качка не разбавляется усреднением по всем пальцам. Медленный
   * дрейф руки съедает базовая линия, остаётся быстрая волна.
   */
  readonly fingerRock: number;
  /** Видимый размер кисти: 0 — далеко, 1 — вплотную к камере. */
  readonly depth: number;
  /** Раскрытость: 0 — кулак, 1 — раскрытая ладонь. */
  readonly openness: number;
  /** Дистанция щипка, нормированная размером кисти: 0 — сомкнута. */
  readonly pinchDistance: number;
  /**
   * Угол качания прижатого пальца от вертикали, радианы.
   *
   * Настоящий бенд — это не «сжать сильнее», а КАЧНУТЬ пальцем: кончик
   * уходит вбок, и нота ползёт вверх. Отношение кончик-запястье при
   * боковом качании почти не меняется, поэтому меряется УГОЛ
   * (запястье→кончик от вертикали): рычаг пальца превращает малое
   * боковое движение в заметный угол. Палец не прижат — 0. Точка
   * отсчёта и шкала бенда — в адаптере (нужна память на нажатие).
   */
  readonly bendAngle: number;
  /**
   * Прижатая «струна»: какой палец сложен сильнее остальных.
   *
   * 0 — ни один (кисть открыта), 1 — указательный, 2 — средний,
   * 3 — безымянный, 4 — мизинец. Это гриф виолончели: ладонь держит
   * базовую позицию (высоту), палец выбирает ноту внутри неё.
   */
  readonly fingerStop: number;
};

// Индексы landmarks MediaPipe Hands (docs/INPUT-BUS.md §7).
const WRIST = 0;
const THUMB_TIP = 4;
const INDEX_TIP = 8;
const INDEX_MCP = 5;
const MIDDLE_MCP = 9;
const RING_MCP = 13;
const PINKY_MCP = 17;
const MIDDLE_TIP = 12;
const RING_TIP = 16;
const PINKY_TIP = 20;

/** Вершины ладони: запястье и основания пальцев — центр и размер кисти. */
const PALM: readonly number[] = [WRIST, INDEX_MCP, MIDDLE_MCP, RING_MCP, PINKY_MCP];

/** Кончики пальцев (без большого): раскрытость — по ним. */
const FINGER_TIPS: readonly number[] = [INDEX_TIP, MIDDLE_TIP, RING_TIP, PINKY_TIP];

/**
 * Рабочая зона высоты, доли кадра: 0.10…0.90.
 *
 * История зоны — два ответа на два желания игрока. Сначала узкое окно
 * 0.25…0.75: малое движение проходит весь ход оси, ноты меняются от
 * тонких перемещений. Потом пришло противоположное: «рука теряется у
 * краёв, диапазона мало» — теперь рабочее почти всё кадр: ход оси
 * длиннее, на ступень приходится больше сантиметров, и рука не
 * «выпадает» из диапазона у краёв кадра.
 */
const HEIGHT_TOP_Y = 0.1;

/** Y опущенной ладони, доли кадра. */
const HEIGHT_BOTTOM_Y = 0.9;

/** Видимый размер кисти «рука далеко», доли ширины кадра. */
const DEPTH_MIN = 0.08;

/** Видимый размер кисти «рука у камеры», доли ширины кадра. */
const DEPTH_MAX = 0.28;

/** Отношение кончик-запястье к кисти у кулака. */
/** Отношение кончик-запястье к кисти у СЛОЖЕННОГО пальца. */
const CURLED_RATIO = 1.1;

const OPENNESS_FIST = 0.9;

/** Отношение кончик-запястье к кисти у раскрытой ладони. */
const OPENNESS_OPEN = 1.7;

const clamp01 = (value: number): number => (value < 0 ? 0 : value > 1 ? 1 : value);

const distance2D = (a: HandPoint, b: HandPoint): number => Math.hypot(a.x - b.x, a.y - b.y);

const point = (landmarks: readonly HandPoint[], index: number): HandPoint => {
  const found = landmarks[index];
  if (found === undefined) {
    // Битый набор landmarks — не исключение, а «руки нет»: адаптер
    // истолкует null как отсутствие руки, не уронив цикл камеры.
    throw new RangeError(`landmark ${index} отсутствует`);
  }
  return found;
};

/**
 * Измерить руку по её landmarks.
 *
 * Нечисловые координаты и битый набор — null: у испорченного кадра нет
 * измерений, и подставлять вместо них нули значило бы дёргать параметры.
 */
export const measureHand = (
  landmarks: readonly HandPoint[],
): HandMeasurements | null => {
  if (landmarks.length < 21) return null;

  const finite = landmarks.every(
    (point) => Number.isFinite(point.x) && Number.isFinite(point.y),
  );
  if (!finite) return null;

  try {
    const wrist = point(landmarks, WRIST);
    const middleMcp = point(landmarks, MIDDLE_MCP);
    const thumbTip = point(landmarks, THUMB_TIP);
    const indexTip = point(landmarks, INDEX_TIP);

    // Размер кисти — базовая единица всех нормировок: он не зависит от
    // разрешения камеры и позиции в кадре.
    const handSize = distance2D(wrist, middleMcp);
    if (handSize <= 0) return null;

    let palmY = 0;
    for (const index of PALM) palmY += point(landmarks, index).y;
    palmY /= PALM.length;
    let palmX = 0;
    for (const index of PALM) palmX += point(landmarks, index).x;
    palmX /= PALM.length;

    // Прижатая «струна»: самый сложенный палец — наименьшее отношение
    // кончик-запястье к кисти среди четырёх. Порог отделяет «сложен»
    // от «вытянут»: у кулака отношение ~0.5–0.9, у раскрытой ладони ~1.7.
    let fingerStop = 0;
    let curledRatio = Number.POSITIVE_INFINITY;
    let pressedTip: HandPoint | null = null;
    for (let finger = 0; finger < FINGER_TIPS.length; finger += 1) {
      const tip = point(landmarks, FINGER_TIPS[finger] ?? INDEX_TIP);
      const distance = distance2D(wrist, tip);
      const ratio = distance / handSize;
      if (ratio < CURLED_RATIO && ratio < curledRatio) {
        curledRatio = ratio;
        fingerStop = finger + 1;
        pressedTip = tip;
      }
    }
    // Сжатие — по всем пальцам, КРОМЕ самого оттопыренного: он вибрирует
    // отдельно, и его растопыренность не должна размывать громкость
    // (просьба игрока: «сжатие остальных, кроме одного оттопыренного»).
    // Пальцы равны — среднее то же; один оттопырен — громкость честная.
    let tipsSum = 0;
    let maxRatio = Number.NEGATIVE_INFINITY;
    for (const finger of FINGER_TIPS) {
      const ratio = distance2D(wrist, point(landmarks, finger)) / handSize;
      tipsSum += ratio;
      if (ratio > maxRatio) maxRatio = ratio;
    }
    const tipsSpan = (tipsSum - maxRatio) / Math.max(FINGER_TIPS.length - 1, 1);
    const fingerRock = point(landmarks, INDEX_TIP).x;
    // Угол качания прижатого пальца: боковое отклонение кончика от
    // вертикали относительно запястья.
    const bendAngle = fingerStop > 0 && pressedTip !== null
      ? Math.atan2(
        pressedTip.x - wrist.x,
        Math.max(wrist.y - pressedTip.y, 1e-6),
      )
      : 0;

    return {
      // Линейная карта palmY: TOP → 1 (рука вверху), BOTTOM → 0.
      height: clamp01((HEIGHT_BOTTOM_Y - palmY) / (HEIGHT_BOTTOM_Y - HEIGHT_TOP_Y)),
      // X кадра уже 0…1: кламп на случай выхода ладони за край.
      palmX: clamp01(palmX),
      fingerRock,
      depth: clamp01((handSize - DEPTH_MIN) / (DEPTH_MAX - DEPTH_MIN)),
      // tipsSpan уже в отношениях к кисти: делить на handSize не нужно.
      openness: clamp01((tipsSpan - OPENNESS_FIST) / (OPENNESS_OPEN - OPENNESS_FIST)),
      pinchDistance: distance2D(thumbTip, indexTip) / handSize,
      fingerStop,
      bendAngle,
    };
  } catch {
    return null;
  }
};
