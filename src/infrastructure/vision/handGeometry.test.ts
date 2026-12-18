import { describe, expect, it } from 'vitest';

import { measureHand } from '~/infrastructure/vision/handGeometry';
import type { HandPoint } from '~/infrastructure/vision/handGeometry';

/** Кисть эталонного размера: запястье внизу, основание среднего пальца выше. */
const HAND_SIZE = 0.2;

/**
 * Собрать схематичную руку: запястье снизу, основания пальцев над ним,
 * кончики — на расстоянии tipsSpanRatio·HAND_SIZE от запястья.
 *
 * Схематичность сознательна: measureHand читает только расстояния, и
 * фикстура должна давать им точные, а не «похожие на руку» значения.
 */
const makeHand = (options: {
  readonly palmY?: number;
  readonly tipsSpanRatio?: number;
  readonly pinchRatio?: number;
  /** Боковой сдвиг кончика УКАЗАТЕЛЬНОГО пальца: качание для бенда. */
  readonly tipOffsetX?: number;
  /** Свой размах для МИЗИНЦА (последнего): «оттопыренный» палец. */
  readonly openTipRatio?: number;
}): HandPoint[] => {
  const palmY = options.palmY ?? 0.5;
  const tipsSpanRatio = options.tipsSpanRatio ?? 1.6;
  const pinchRatio = options.pinchRatio ?? 1.2;
  const tipOffsetX = options.tipOffsetX ?? 0;
  const openTipRatio = options.openTipRatio ?? null;

  const points: HandPoint[] = [];
  const at = (x: number, y: number): void => {
    points.push({ x, y, z: 0 });
  };

  const wristX = 0.5;
  const wristY = palmY + HAND_SIZE;
  const tipY = wristY - tipsSpanRatio * HAND_SIZE;

  // 0 запястье, 1–4 большой (CMC, MCP, IP, TIP).
  at(wristX, wristY);
  at(wristX - 0.02, wristY - HAND_SIZE * 0.2);
  at(wristX - 0.04, wristY - HAND_SIZE * 0.4);
  at(wristX - 0.06, wristY - HAND_SIZE * 0.6);
  // Кончик большого — на высоте кончика указательного, с горизонтальным
  // зазором pinchRatio·HAND_SIZE·0.5: щипок — это сведение зазора в ноль.
  at(wristX + pinchRatio * HAND_SIZE * 0.5, tipY);

  // 5–8 указательный, 9–12 средний, 13–16 безымянный, 17–20 мизинец.
  // Все пальцы на одной вертикали: расстояние кончик-запястье равно
  // tipsSpanRatio·HAND_SIZE точно, без горизонтальных поправок.
  const fingers: readonly (readonly [number, boolean])[] = [
    [0.5 + tipOffsetX, true],
    [0.5, true],
    [0.5, true],
    [0.5, true],
  ];
  let fingerIndex = 0;
  for (const [x, withTip] of fingers) {
    at(x, palmY); // MCP
    at(x, palmY - HAND_SIZE * 0.5);
    at(x, palmY - HAND_SIZE * 0.8);
    if (withTip) {
      // Мизинец (последний) может быть «оттопырен» — свой размах.
      const tipOffsetY = fingerIndex === 3 && openTipRatio !== null
        ? (openTipRatio - tipsSpanRatio) * HAND_SIZE
        : 0;
      // Качание — боковой сдвиг кончика (тест с tipOffsetX).
      at(x + tipOffsetX, tipY + tipOffsetY);
    } else {
      at(x, wristY - HAND_SIZE * 0.7);
    }
    fingerIndex += 1;
  }
  return points;
};

describe('measureHand', () => {
  it('раскрытая ладонь по центру кадра: высота около середины, глубина по размеру', () => {
    const hand = measureHand(makeHand({ palmY: 0.5 }));
    expect(hand).not.toBeNull();
    // Высота — по среднему Y ладони (запястье + основания пальцев): центр
    // кисти на 0.04 кадра ниже «palmY» фикстуры.
    expect(hand?.height).toBeCloseTo(0.44, 1);
    // Качание пальца снимается с X кончика указательного: в кадре пальцы
    // вверх, и вибрато качает кончик ГОРИЗОНТАЛЬНО.
    expect(hand?.fingerRock).toBe(0.5);
    expect(hand?.depth).toBeCloseTo((HAND_SIZE - 0.08) / 0.2, 1);
    expect(hand?.openness).toBeCloseTo(0.875, 1);
  });

  it('поднятая ладонь даёт верх шкалы, опущенная — низ', () => {
    const up = measureHand(makeHand({ palmY: 0.1 }));
    const down = measureHand(makeHand({ palmY: 0.89 }));
    // Зона широкая (0.1…0.9 кадра): поднятая рука почти у верха шкалы,
    // но не за краем — диапазон больше, и ось не «упирается» в потолок.
    expect(up?.height).toBeCloseTo(0.95, 2);
    expect(down?.height).toBe(0);
  });

  it('кулак — раскрытость около нуля, ладонь — к единице', () => {
    const fist = measureHand(makeHand({ tipsSpanRatio: 0.5 }));
    const open = measureHand(makeHand({ tipsSpanRatio: 1.7 }));
    expect(fist?.openness).toBe(0);
    expect(open?.openness).toBe(1);
  });

  it('один оттопыренный палец не размывает сжатие остальных', () => {
    // Три пальца сжаты (0.55), один оттопырен (1.7): раньше среднее по
    // четырём размывало кулак до «полусжатия», теперь оттопыренный
    // исключён и сжатие честное (просьба игрока).
    const squeezed = measureHand(makeHand({ tipsSpanRatio: 0.55, openTipRatio: 1.7 }));
    expect(squeezed?.openness).toBe(0);
  });

  it('качание прижатого пальца даёт угол бенда', () => {
    // Кончик качнулся вбок на 0.03 кадра при плече 0.18: угол ~0.165 рад.
    // Шкала бенда — в адаптере (точка отсчёта на нажатие).
    const rocked = measureHand(makeHand({ tipsSpanRatio: 0.9, tipOffsetX: 0.03 }));
    expect(rocked?.bendAngle).toBeCloseTo(Math.atan2(0.03, 0.18), 3);
    // Палец не прижат и кончик на месте — ноль.
    const still = measureHand(makeHand({}));
    expect(still?.bendAngle).toBe(0);
    const open = measureHand(makeHand({ tipsSpanRatio: 1.7, tipOffsetX: 0.05 }));
    expect(open?.bendAngle).toBe(0);
  });

  it('щипок: сомкнутые большой и указатель — дистанция близка к нулю', () => {
    // Нормированный зазор = pinchRatio·0.5.
    const pinched = measureHand(makeHand({ pinchRatio: 0.2 }));
    const apart = measureHand(makeHand({ pinchRatio: 2.4 }));
    expect(pinched?.pinchDistance).toBeLessThan(0.3);
    expect(apart?.pinchDistance).toBeGreaterThan(1);
  });

  it('руки меньше 21 точек не существует', () => {
    expect(measureHand(makeHand({ palmY: 0.5 }).slice(0, 10))).toBeNull();
  });

  it('сложенный палец — прижатая струна: гриф видит номер', () => {
    // Кулак (все соотношения 0.5) — самый сильный «прижим» без разницы,
    // детерминированно берётся первый (указательный).
    const fist = measureHand(makeHand({ tipsSpanRatio: 0.5 }));
    expect(fist?.fingerStop).toBe(1);
    // Мизинец сложен сильнее прочих: tipsSpanRatio относится ко ВСЕМ
    // кончикам; отдельно сложенный безымянный не выражен в фикстуре —
    // проверяем открытую ладонь: ни один не прижат.
    const open = measureHand(makeHand({ tipsSpanRatio: 1.7 }));
    expect(open?.fingerStop).toBe(0);
  });

  it('нечисловые координаты — null, а не выдуманные измерения', () => {
    const hand = makeHand({ palmY: 0.5 });
    hand[0] = { x: Number.NaN, y: 0.5, z: 0 };
    expect(measureHand(hand)).toBeNull();
  });
});

describe('measureHand — palmX', () => {
  it('ладонь слева — X около нуля, справа — около единицы', () => {
    const left = measureHand(makeHand({ palmY: 0.5 }).map((point) => ({ ...point, x: point.x - 0.4 })));
    const right = measureHand(makeHand({ palmY: 0.5 }).map((point) => ({ ...point, x: point.x + 0.4 })));
    expect(left?.palmX).toBeLessThan(0.3);
    expect(right?.palmX).toBeGreaterThan(0.7);
  });
});
