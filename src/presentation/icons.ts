/**
 * Иконки: маленький набор inline-SVG вместо текстовых кнопок.
 *
 * Зачем свой набор: lucide — зависимость и бандл; здесь десять путей,
 * которые рисуются цветом текста (currentColor) и стоят ноль байт в бандле.
 * Каждая иконка обязана иметь title (подсказку): иконка без слов понятна,
 * только пока есть чем её подписать.
 */

export type IconName =
  | 'cello'
  | 'theremin'
  | 'camera'
  | 'midi'
  | 'vibrato'
  | 'echo'
  | 'play'
  | 'stop'
  | 'data'
  | 'menu'
  | 'scale'
  | 'shrink'
  | 'expand'
  | 'clear'
  | 'cube'
  | 'arp';

/** Путь иконки: 24×24, stroke, без заливки. */
const PATHS: Record<IconName, string> = {
  // Смычок над струнами: диагональ + три линии.
  cello: 'M3 21 L21 3 M6 15 L14 15 M6 18 L15 18 M6 21 L16 21',
  // Синусоида — характерный звук терменвокса.
  theremin: 'M2 12 Q 6 3 10 12 T 18 12 Q 20 15 22 12 M2 12 h0',
  // Камера: корпус и объектив.
  camera: 'M4 8 h10 a2 2 0 0 1 2 2 v6 a2 2 0 0 1 -2 2 H4 a2 2 0 0 1 -2 -2 v-6 a2 2 0 0 1 2 -2 M16 11 L21 8 v8 L16 13 z',
  // MIDI: клавиши.
  midi: 'M4 5 h16 v14 h-16 z M8 5 v8 M12 5 v8 M16 5 v8 M4 13 h16',
  // Вибрато: синус с растущей амплитудой.
  vibrato: 'M2 12 Q 5 9 8 12 Q 11 15 14 12 Q 17 6 20 4 M2 12 h0',
  // Эхо: расходящиеся дуги.
  echo: 'M6 12 h2 M10 8 a6 6 0 0 1 0 8 M14 5 a10 10 0 0 1 0 14 M18 20 h-20',
  // Данные: столбики журнала.
  data: 'M4 20 v-8 M10 20 v-14 M16 20 v-6 M22 20 h-20',
  // Снова играем: треугольник.
  play: 'M7 4 L20 12 L7 20 z',
  // Остановить: квадрат.
  stop: 'M6 6 h12 v12 h-12 z',
  // Меню: три точки.
  menu: 'M12 5 h0.01 M12 12 h0.01 M12 19 h0.01',
  // Лад: ступени.
  scale: 'M4 20 h4 v-4 h4 v-4 h4 v-4 h4',
  // Короче: углы внутрь.
  shrink: 'M9 4 H4 v5 M15 4 h5 v5 M9 20 H4 v-5 M15 20 h5 v-5',
  // Длиннее: углы наружу.
  expand: 'M4 9 V4 h5 M20 9 V4 h-5 M4 15 v5 h5 M20 15 v5 h-5',
  // Очистить: крест.
  clear: 'M5 5 L19 19 M19 5 L5 19',
  // 3D: куб.
  cube: 'M12 3 L21 8 v8 L12 21 L3 16 V8 z M12 12 L21 8 M12 12 L3 8 M12 12 v9',
  // Арпеджио: восходящие ноты.
  arp: 'M4 19 h4 M9 14 h4 M14 9 h4 M4 19 L14 9 M18 5 h0.01',
};

/** SVG-разметка иконки: вставляется в кнопку через innerHTML. */
export const iconSvg = (name: IconName): string =>
  `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${PATHS[name]}"/></svg>`;

export type IconButtonOptions = {
  readonly icon: IconName;
  /** Подсказка: обязательна — иконка без слов нечитаема. */
  readonly title: string;
  readonly active?: boolean;
  readonly onClick: () => void;
};

/** Кнопка-иконка: компактный квадрат с подписью в title. */
export const createIconButton = (options: IconButtonOptions): HTMLButtonElement => {
  const button = document.createElement('button');
  button.className = options.active === true ? 'iconbtn iconbtn--active' : 'iconbtn';
  button.type = 'button';
  button.title = options.title;
  button.setAttribute('aria-label', options.title);
  button.innerHTML = iconSvg(options.icon);
  button.addEventListener('click', options.onClick);
  return button;
};
