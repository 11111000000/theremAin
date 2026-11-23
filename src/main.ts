/**
 * Точка входа.
 *
 * Пока это только заготовка: каркас M0 — слои домена и инфраструктуры.
 * Настоящая сборка приложения (движок звука, редактор привязок) появится на
 * этапах M1–M3.
 *
 * Импорт через «~» идёт специально: так же работают все остальные модули,
 * и сборка ниже служит проверкой, что алиас настроен и в Vite, и в Vitest.
 */
import { median } from '~/domain/util/median';

const root = document.querySelector<HTMLElement>('main');

if (root) {
  const status = document.createElement('p');
  status.className = 'status';
  status.textContent = `M0: домен собран · медиана(${median([3, 1, 2])}) = ${median([3, 1, 2])}`;
  root.append(status);
}
