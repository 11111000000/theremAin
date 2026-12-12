import { fileURLToPath, URL } from 'node:url';

import { defineConfig } from 'vite';

/**
 * Конфигурация термена.
 *
 * Проект маленький, поэтому конфиг минимальный: без PWA-плагина (офлайн-режим
 * — этап M5) и без ручных чунков (базовый бандл < 250 KB gzip, разбивать
 * нечего). Камерный адаптер (MediaPipe) в M5 подключится отдельным
 * `import()` — Vite вынесет его в отдельный чанк автоматически.
 */
export default defineConfig({
  worker: {
    format: 'es',
  },
  resolve: {
    // Тот же алиас, что и в tsconfig.json: «~» — корень исходников.
    // Без него value-импорты вида «~/domain/audio/pitchTracker» не соберутся,
    // хотя типы проходят (paths в tsconfig).
    alias: {
      '~': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
  },
  build: {
    target: 'es2022',
    sourcemap: true,
  },
});
