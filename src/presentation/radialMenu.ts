/**
 * Круговое меню поверх сцены: одна кнопка — все функции рядом.
 *
 * Зачем так
 * ---------
 * Экран — это визуализация рук и звука, и она не должна быть завалена
 * панелями (просьба игрока: «меню из кнопки, которое не мешает»). Кнопка
 * живёт в углу; по нажатии вокруг неё расходятся пункты по кругу — рука
 * тянется из любой точки экрана в одно и то же место.
 *
 * Производительность: меню не рисуется в кадровом цикле — это обычный
 * DOM, который появляется только пока открыт. Для сцены он бесплатен.
 */

import { iconSvg, type IconName } from '~/presentation/icons';

/** Пункт меню: иконка, подпись и что сделать. */
export type RadialMenuItem = {
  readonly icon: IconName;
  /** Короткая подпись: видна на пункте всегда, а не только по наведению. */
  readonly label: string;
  readonly action: () => void;
  /** Подсветить пункт (например, «запись идёт»). */
  readonly active?: () => boolean;
};

/**
 * Раскладка пунктов по кругу.
 *
 * Первый пункт сверху, дальше по часовой; радиус фиксированный — пункты
 * ставит DOM (fixed-позиция от центра кнопки), здесь только математика.
 */
export const radialMenuLayout = (
  count: number,
  radius = 116,
): readonly { readonly x: number; readonly y: number }[] => {
  const spots: { x: number; y: number }[] = [];
  const total = Math.max(count, 1);
  for (let index = 0; index < total; index += 1) {
    const angle = -Math.PI / 2 + (index * 2 * Math.PI) / total;
    spots.push({
      x: Math.round(Math.cos(angle) * radius),
      y: Math.round(Math.sin(angle) * radius),
    });
  }
  return spots;
};

export type RadialMenu = {
  readonly element: HTMLElement;
  readonly destroy: () => void;
};

/** Создать круговое меню. */
export const createRadialMenu = (options: {
  readonly items: readonly RadialMenuItem[];
  readonly title?: string;
}): RadialMenu => {
  const root = document.createElement('div');
  root.className = 'radial';

  const fab = document.createElement('button');
  fab.type = 'button';
  fab.className = 'radial__fab';
  const title = options.title ?? 'Меню';
  fab.setAttribute('aria-label', title);
  fab.title = title;
  fab.innerHTML = iconSvg('menu');

  const overlay = document.createElement('div');
  overlay.className = 'radial__overlay';
  const ring = document.createElement('div');
  ring.className = 'radial__ring';
  overlay.append(ring);

  const close = (): void => {
    root.classList.remove('radial--open');
  };

  const open = (): void => {
    // Пункты расходятся от ЦЕНТРА ЭКРАНА, а не от кнопки: кнопка в углу,
    // и круг от неё уезжал бы за экран телефона. Радиус — по размеру
    // окна, чтобы пункты гарантированно влезли.
    const cx = window.innerWidth / 2;
    const cy = window.innerHeight / 2;
    const radius = Math.max(84, Math.min(150, Math.floor(Math.min(window.innerWidth, window.innerHeight) / 2) - 72));
    const spots = radialMenuLayout(options.items.length, radius);
    ring.replaceChildren(...options.items.map((item, index) => {
      const spot = spots[index] ?? { x: 0, y: 0 };
      const button = document.createElement('button');
      button.type = 'button';
      button.className = item.active?.() === true
        ? 'radial__item radial__item--active'
        : 'radial__item';
      button.title = item.label;
      button.setAttribute('aria-label', item.label);
      // Подпись видна ВСЕГДА: на телефоне наведения нет, и по голой
      // иконке не понять, что пункт делает (просьба игрока).
      button.innerHTML = `${iconSvg(item.icon)}<span class="radial__label">${item.label}</span>`;
      // Страховка: пункт не выходит за экран, даже если круг упёрся.
      // Пилюля с подписью шире круглой иконки: страхуемся от краёв шире.
      const left = Math.min(Math.max(cx + spot.x, 48), window.innerWidth - 48);
      const top = Math.min(Math.max(cy + spot.y, 44), window.innerHeight - 44);
      button.style.left = `${Math.round(left)}px`;
      button.style.top = `${Math.round(top)}px`;
      button.addEventListener('click', () => {
        close();
        item.action();
      });
      return button;
    }));
    root.classList.add('radial--open');
  };

  fab.addEventListener('click', () => {
    if (root.classList.contains('radial--open')) close();
    else open();
  });
  overlay.addEventListener('click', (event) => {
    // Клик мимо пункта — просто закрыть: выбор уже сделан или передумал.
    if (event.target === overlay || event.target === ring) close();
  });

  root.append(fab, overlay);

  return {
    element: root,
    destroy: () => {
      close();
      root.replaceChildren();
    },
  };
};
