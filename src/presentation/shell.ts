/**
 * Оболочка экрана: один каркас вместо стопки разных блоков.
 *
 * Приложение выросло из «одного индикатора» в сцену, ритм, камеру,
 * редактор привязок. Если каждый модуль приносит свой блок, экран
 * превращается в простыню. Оболочка задаёт общий каркас: шапка, карточки
 * в одном столбце и одна спокойная кнопка «ещё» для второстепенного.
 *
 * Компоненты по-прежнему создают свои элементы — оболочка только
 * раскладывает их по местам. Значит, модуль можно переиспользовать и вне
 * этого экрана (тесты, другой вход), а каркас — поменять, не трогая их.
 */

/** Секция экрана. */
export type ShellSection = {
  /** Заголовок секции; без него секция просто карточка с содержимым. */
  readonly title?: string;
  /** Пояснение под заголовком. */
  readonly hint?: string;
  /** Содержимое секции. */
  readonly element: HTMLElement;
};

export type ShellOptions = {
  /** Заголовок приложения. */
  readonly title: string;
  /** Подзаголовок: одна строка о том, что это. */
  readonly lede: string;
  /** Секции сверху вниз: главное — выше. */
  readonly sections: readonly ShellSection[];
  /** Второстепенное — под одной кнопкой. */
  readonly more?: {
    readonly summary: string;
    readonly elements: readonly HTMLElement[];
  };
};

export type Shell = {
  readonly element: HTMLElement;
  readonly destroy: () => void;
};

/** План экрана: чистое описание того, что и где стоит. */
export type ShellPlan = {
  readonly title: string;
  readonly lede: string;
  readonly sections: readonly ShellSection[];
  readonly more?: { readonly summary: string; readonly elements: readonly HTMLElement[] } | undefined;
};

/**
 * План экрана.
 *
 * Чистая функция — потому что в проекте нет jsdom: DOM собирать и
 * проверять нечем. План описывает, что на экране и в каком порядке, а
 * `createShell` превращает его в узлы.
 */
export const shellPlan = (options: ShellOptions): ShellPlan => ({
  title: options.title,
  lede: options.lede,
  sections: options.sections,
  more: options.more,
});

/** Собрать экран. */
export const createShell = (options: ShellOptions): Shell => {
  const plan = shellPlan(options);
  const root = document.createElement('div');
  root.className = 'app';

  const head = document.createElement('header');
  head.className = 'app__head';
  const title = document.createElement('h1');
  title.className = 'app__title';
  title.textContent = plan.title;
  const lede = document.createElement('p');
  lede.className = 'app__lede';
  lede.textContent = plan.lede;
  head.append(title, lede);
  root.append(head);

  for (const section of plan.sections) {
    const card = document.createElement('section');
    card.className = 'card';
    if (section.title !== undefined) {
      const heading = document.createElement('h2');
      heading.className = 'card__title';
      heading.textContent = section.title;
      card.append(heading);
    }
    if (section.hint !== undefined) {
      const hint = document.createElement('p');
      hint.className = 'card__hint';
      hint.textContent = section.hint;
      card.append(hint);
    }
    card.append(section.element);
    root.append(card);
  }

  if (plan.more !== undefined) {
    const more = document.createElement('details');
    more.className = 'more';
    const summary = document.createElement('summary');
    summary.textContent = plan.more.summary;
    const body = document.createElement('div');
    body.className = 'more__body';
    for (const element of plan.more.elements) body.append(element);
    more.append(summary, body);
    root.append(more);
  }

  return {
    element: root,
    destroy: () => {
      root.replaceChildren();
    },
  };
};
