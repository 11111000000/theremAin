import { defineConfig } from 'vitest/config';

/**
 * Тесты только домена: чистые функции, без DOM и без Web Audio.
 * Инфраструктура проверяется отдельно (с mock-графом), в этом наборе она
 * не участвует.
 */
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
