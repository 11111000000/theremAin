/**
 * Редактор привязок: «источник → параметр» без правки кода (FR-14).
 *
 * Как и остальные компоненты, редактор разделён: `bindingsEditorView` —
 * чистая функция «данные → что показать» (тестируется без DOM),
 * `createBindingsEditor` — DOM. Логика привязок здесь не живёт: редактор
 * собирает списки и зовёт `session.setBindings`, всё остальное делает
 * домен.
 *
 * Правило «любой вход → любой параметр» показывает свои границы честно:
 * ось связывается с параметром, триггер — с действием. Связать удар с
 * «громкостью» редактор не даст — не потому, что жалко, а потому что
 * «удар = громкость» не имеет музыкального смысла (docs/INPUT-BUS.md §5).
 */

import type { Registry } from '~/application/registry';
import type { Profile } from '~/application/profiles';
import type { ActionBinding, Binding } from '~/domain/binding/types';
import type { ParamBank } from '~/domain/params/types';

/** Канал источника в списке редактора. */
export type EditorChannelView = {
  readonly source: string;
  readonly channel: string;
  readonly label: string;
  readonly kind: 'axis' | 'trigger';
};

/** Параметр в списке редактора. */
export type EditorParamView = {
  readonly id: string;
  readonly label: string;
};

/** Строка существующей привязки. */
export type EditorBindingRow = {
  readonly id: string;
  readonly channel: string;
  readonly target: string;
  readonly enabled: boolean;
};

/** Строка существующей привязки действия. */
export type EditorActionRow = {
  readonly id: string;
  readonly channel: string;
  readonly action: string;
  readonly enabled: boolean;
};

/** Представление редактора целиком. */
export type BindingsEditorView = {
  readonly channels: readonly EditorChannelView[];
  readonly params: readonly EditorParamView[];
  readonly bindingRows: readonly EditorBindingRow[];
  readonly actionRows: readonly EditorActionRow[];
};

export const bindingsEditorView = (options: {
  readonly registry: Registry;
  readonly params: ParamBank;
  readonly bindings: readonly Binding[];
  readonly actionBindings: readonly ActionBinding[];
}): BindingsEditorView => {
  const channels: EditorChannelView[] = options.registry.capabilities.map((capability) => ({
    source: '',
    channel: capability.channel,
    label: capability.label,
    kind: capability.kind,
  }));
  const params: EditorParamView[] = [...options.params.values()]
    .map((spec) => ({ id: spec.id, label: spec.label }));

  return {
    channels,
    params,
    bindingRows: options.bindings.map((binding) => ({
      id: binding.id,
      channel: binding.channel,
      target: binding.target,
      enabled: binding.enabled,
    })),
    actionRows: options.actionBindings.map((binding) => ({
      id: binding.id,
      channel: binding.channel,
      action: binding.action,
      enabled: binding.enabled,
    })),
  };
};

export type BindingsEditorOptions = {
  readonly session: {
    readonly setBindings: (bindings: readonly Binding[], actionBindings?: readonly ActionBinding[]) => void;
  };
  readonly registry: Registry;
  readonly params: ParamBank;
  /** Сохранённые профили: API из application/profiles. */
  readonly profiles: {
    readonly load: () => readonly Profile[];
    readonly save: (profiles: readonly Profile[]) => void;
    readonly active: () => string | null;
    readonly setActive: (name: string | null) => void;
    readonly exportJson: (profile: Profile) => string;
    readonly importJson: (json: string) => Profile | null;
  };
};

export type BindingsEditor = {
  readonly element: HTMLElement;
  readonly destroy: () => void;
};

/** Имя профиля, если активного ещё нет. */
const DEFAULT_PROFILE_NAME = 'Мой';

const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
): HTMLElementTagNameMap[K] => {
  const node: HTMLElementTagNameMap[K] = document.createElement(tag);
  if (className !== undefined) node.className = className;
  return node;
};

/** Наполнить select вариантами: value → подпись. */
const fillSelect = (select: HTMLSelectElement, items: readonly { value: string; label: string }[]): void => {
  const options = items.map((item) => {
    const option = document.createElement('option');
    option.value = item.value;
    option.textContent = item.label;
    return option;
  });
  select.replaceChildren(...options);
};

/** Создать редактор привязок над сессией. */
export const createBindingsEditor = (options: BindingsEditorOptions): BindingsEditor => {
  const { session, registry, params, profiles } = options;

  let bindings: readonly Binding[] = registry.bindings;
  let actionBindings: readonly ActionBinding[] = registry.actionBindings;

  const root = el('div', 'bindings');

  // ── Связи «ось → параметр» ──────────────────────────────────────────
  const bindingRows = el('div', 'bindings__rows');
  const channelSelect = document.createElement('select');
  channelSelect.className = 'bindings__select';
  const paramSelect = document.createElement('select');
  paramSelect.className = 'bindings__select';
  const addBindingButton = el('button', 'bindings__button');
  addBindingButton.type = 'button';
  addBindingButton.textContent = 'Связать';

  const view = bindingsEditorView({ registry, params, bindings, actionBindings });
  fillSelect(
    channelSelect,
    view.channels.filter((channel) => channel.kind === 'axis')
      .map((channel) => ({ value: channel.channel, label: `${channel.label} (${channel.channel})` })),
  );
  fillSelect(paramSelect, view.params.map((param) => ({ value: param.id, label: `${param.label} (${param.id})` })));

  /**
   * Тихое автосохранение активного профиля.
   *
   * Раньше привязки жили только в памяти до явного «Сохранить» — и человек
   * терял настройки, не зная об этом. Теперь любое изменение сразу уходит в
   * профиль: кнопка «Сохранить» остаётся для «сохранить как…», а молчаливая
   * работа автосохранения не требует ничего от человека.
   */
  const autosave = (): void => {
    const name = profiles.active() ?? DEFAULT_PROFILE_NAME;
    const rest = profiles.load().filter((profile) => profile.name !== name);
    profiles.save([...rest, { name, bindings, actionBindings }]);
    profiles.setActive(name);
  };

  const apply = (): void => {
    session.setBindings(bindings, actionBindings);
    autosave();
  };

  const renderRows = (): void => {
    const current = bindingsEditorView({ registry, params, bindings, actionBindings });
    const rowNodes = current.bindingRows.map((row) => {
      const rowEl = el('div', 'bindings__row');
      const label = el('span', 'bindings__rowlabel');
      label.textContent = `${row.channel} → ${row.target}`;
      const toggle = document.createElement('input');
      toggle.type = 'checkbox';
      toggle.checked = row.enabled;
      toggle.addEventListener('change', () => {
        bindings = bindings.map((binding) => (binding.id === row.id
          ? { ...binding, enabled: toggle.checked }
          : binding));
        apply();
        renderRows();
      });
      const remove = el('button', 'bindings__remove');
      remove.type = 'button';
      remove.textContent = '×';
      remove.addEventListener('click', () => {
        bindings = bindings.filter((binding) => binding.id !== row.id);
        apply();
        renderRows();
      });
      rowEl.append(label, toggle, remove);
      return rowEl;
    });
    bindingRows.replaceChildren(...rowNodes);
  };

  addBindingButton.addEventListener('click', () => {
    const channel = channelSelect.value;
    const target = paramSelect.value;
    if (channel === '' || target === '') return;
    // Повторная связка того же канала с тем же параметром бессмысленна:
    // это та же привязка, а не новая.
    if (bindings.some((binding) => binding.channel === channel && binding.target === target)) return;
    // Источник — по принадлежности канала адаптеру: канал уникален в шине,
    // и реестр — то место, где каналы «знают» своих адаптеров.
    const source = registry.adapters.find(
      (adapter) => adapter.capabilities.some((capability) => capability.channel === channel),
    )?.id ?? channel.split('.')[0] ?? channel;
    bindings = [...bindings, {
      id: `${channel}->${target}`,
      source,
      channel,
      target,
      transform: {
        invert: false,
        curve: 'linear',
        deadzone: 0.05,
        gain: 1,
        clamp: true,
      },
      enabled: true,
      priority: 5,
    }];
    apply();
    renderRows();
  });

  // ── Действия «триггер → действие» ───────────────────────────────────
  const actionRows = el('div', 'bindings__rows');
  const renderActionRows = (): void => {
    const current = bindingsEditorView({ registry, params, bindings, actionBindings });
    const rowNodes = current.actionRows.map((row) => {
      const rowEl = el('div', 'bindings__row');
      const label = el('span', 'bindings__rowlabel');
      label.textContent = `${row.channel} ⇒ ${row.action}`;
      const toggle = document.createElement('input');
      toggle.type = 'checkbox';
      toggle.checked = row.enabled;
      toggle.addEventListener('change', () => {
        actionBindings = actionBindings.map((binding) => (binding.id === row.id
          ? { ...binding, enabled: toggle.checked }
          : binding));
        apply();
        renderActionRows();
      });
      rowEl.append(label, toggle);
      return rowEl;
    });
    actionRows.replaceChildren(...rowNodes);
  };

  // ── Профили ─────────────────────────────────────────────────────────
  const nameInput = document.createElement('input');
  nameInput.className = 'bindings__input';
  nameInput.placeholder = 'Имя профиля';
  const profileSelect = document.createElement('select');
  profileSelect.className = 'bindings__select';
  const exportArea = document.createElement('textarea');
  exportArea.className = 'bindings__area';

  const refreshProfileSelect = (): void => {
    fillSelect(profileSelect, profiles.load().map((profile) => ({
      value: profile.name,
      label: profile.name,
    })));
  };

  const saveButton = el('button', 'bindings__button');
  saveButton.type = 'button';
  saveButton.textContent = 'Сохранить';
  saveButton.addEventListener('click', () => {
    const name = nameInput.value.trim();
    if (name === '') return;
    const rest = profiles.load().filter((profile) => profile.name !== name);
    profiles.save([...rest, { name, bindings, actionBindings }]);
    profiles.setActive(name);
    refreshProfileSelect();
    profileSelect.value = name;
  });

  const loadButton = el('button', 'bindings__button');
  loadButton.type = 'button';
  loadButton.textContent = 'Загрузить';
  loadButton.addEventListener('click', () => {
    const name = profileSelect.value;
    const found = profiles.load().find((profile) => profile.name === name);
    if (found === undefined) return;
    bindings = found.bindings;
    actionBindings = found.actionBindings;
    profiles.setActive(name);
    apply();
    renderRows();
    renderActionRows();
  });

  const deleteButton = el('button', 'bindings__button');
  deleteButton.type = 'button';
  deleteButton.textContent = 'Удалить';
  deleteButton.addEventListener('click', () => {
    const name = profileSelect.value;
    profiles.save(profiles.load().filter((profile) => profile.name !== name));
    if (profiles.active() === name) profiles.setActive(null);
    refreshProfileSelect();
  });

  const exportButton = el('button', 'bindings__button');
  exportButton.type = 'button';
  exportButton.textContent = 'Экспорт';
  exportButton.addEventListener('click', () => {
    exportArea.value = profiles.exportJson({ name: nameInput.value.trim() || 'профиль', bindings, actionBindings });
  });

  const importButton = el('button', 'bindings__button');
  importButton.type = 'button';
  importButton.textContent = 'Импорт';
  importButton.addEventListener('click', () => {
    const imported = profiles.importJson(exportArea.value);
    if (imported === null) return;
    bindings = imported.bindings;
    actionBindings = imported.actionBindings;
    nameInput.value = imported.name;
    apply();
    renderRows();
    renderActionRows();
  });

  // ── Сборка ──────────────────────────────────────────────────────────
  const sectionTitle = (text: string): HTMLElement => {
    const title = el('div', 'bindings__title');
    title.textContent = text;
    return title;
  };

  const bindingControls = el('div', 'bindings__controls');
  bindingControls.append(channelSelect, paramSelect, addBindingButton);

  const profileControls = el('div', 'bindings__controls');
  profileControls.append(nameInput, profileSelect, saveButton, loadButton, deleteButton, exportButton, importButton);

  root.append(
    sectionTitle('Ось → параметр'),
    bindingRows,
    bindingControls,
    sectionTitle('Триггер → действие'),
    actionRows,
    sectionTitle('Профили'),
    profileControls,
    exportArea,
  );

  renderRows();
  renderActionRows();
  refreshProfileSelect();
  const active = profiles.active();
  if (active !== null) profileSelect.value = active;

  return {
    element: root,
    destroy: () => {
      root.replaceChildren();
    },
  };
};
