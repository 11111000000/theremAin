/**
 * Точка входа.
 *
 * Пока это только заготовка: каркас M0 — слои домена и инфраструктуры.
 * Настоящая сборка приложения (движок звука, редактор привязок) появится на
 * этапах M1–M3.
 *
 * Адаптер микрофона импортируется уже сейчас — не ради красоты, а ради
 * честной сборки: воркер детекции высоты подключается через
 * `new Worker(new URL('./pitchWorker.ts', import.meta.url))`, и этот паттерн
 * разбирается именно сборщиком. Пока он не встречается в графе импортов,
 * ошибку в нём можно обнаружить только в браузере — то есть слишком поздно.
 */
import { createMicAdapter } from '~/infrastructure/adapters/micAdapter';

const adapter = createMicAdapter();
const root = document.querySelector<HTMLElement>('main');

if (root) {
  const status = document.createElement('p');
  status.className = 'status';
  status.textContent = `M0: шина собрана · каналы: ${adapter.capabilities
    .map((capability) => capability.channel)
    .join(', ')}`;
  root.append(status);
}
