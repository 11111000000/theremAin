import { fileURLToPath, URL } from 'node:url';

import { defineConfig } from 'vitest/config';

/**
 * Тесты только домена: чистые функции, без DOM и без Web Audio.
 * Инфраструктура проверяется отдельно (с mock-графом), в этом наборе она
 * не участвует.
 */
export default defineConfig({
  resolve: {
    // Алиас обязан совпадать с vite.config.ts, иначе тесты не найдут
    // модули, которые собирает приложение (vitest.config.ts отдельный файл
    // и не наследует resolve из vite.config.ts).
    alias: {
      '~': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
