import js from '@eslint/js';
import tseslint from 'typescript-eslint';

/**
 * Границы слоёв проверяются линтером, а не договорённостью.
 *
 * Направление импортов:
 *   domain        ← никто (чистые функции, ноль зависимостей от слоёв)
 *   application   ← domain, infrastructure (реестр адаптеров)
 *   infrastructure← domain
 *   presentation  ← domain, application, infrastructure (реестр, не адаптеры)
 *
 * Отдельное правило: **конкретный адаптер импортируется только реестром**
 * (`src/application/registry.ts`). Всё остальное — включая UI редактора
 * привязок — видит адаптеров только через реестр, по описаниям каналов.
 */
const crossLayer = (patterns) => [
  'error',
  {
    patterns: patterns.map((p) => ({
      group: [p, `${p}/**`],
      message: `запрещён импорт через слой: ${p}`,
    })),
  },
];

export default [
  {
    ignores: ['dist/**', 'node_modules/**', 'coverage/**'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.ts'],
    languageOptions: {
      parserOptions: {
        ecmaVersion: 'latest',
        sourceType: 'module',
      },
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },

  {
    // domain: чистые функции. Ни Web API, ни слоёв, ни console.
    files: ['src/domain/**/*.ts'],
    rules: {
      'no-restricted-imports': crossLayer([
        '~/application',
        '~/infrastructure',
        '~/presentation',
      ]),
      'no-console': 'error',
    },
  },
  {
    // Тесты домена могут пользоваться console (assert-ы, отладка).
    files: ['src/domain/**/*.test.ts'],
    rules: { 'no-console': 'off' },
  },

  {
    // application: оркестрация режимов. Без DOM, адаптеры — только через реестр.
    files: ['src/application/**/*.ts'],
    ignores: ['src/application/registry.ts'],
    rules: {
      'no-restricted-imports': crossLayer([
        '~/presentation',
        '~/infrastructure/adapters',
      ]),
      'no-console': 'error',
    },
  },
  {
    // Реестр — единственное место, которому положено знать про адаптеры.
    files: ['src/application/registry.ts'],
    rules: { 'no-console': 'error' },
  },
  {
    files: ['src/application/**/*.test.ts'],
    rules: { 'no-console': 'off' },
  },

  {
    // infrastructure: браузерные API. Конкретные адаптеры — изолированы.
    files: ['src/infrastructure/**/*.ts'],
    ignores: ['src/infrastructure/adapters/**'],
    rules: {
      'no-restricted-imports': crossLayer([
        '~/application',
        '~/presentation',
        '~/infrastructure/adapters',
      ]),
    },
  },
  {
    // Адаптер — самодостаточная единица: домен, утилиты и общий аудио-движок.
    // Других адаптеров адаптер не видит: «источник знает про источник» — это
    // снова связность в коде вместо привязок.
    files: ['src/infrastructure/adapters/**'],
    ignores: ['src/infrastructure/adapters/**/*.test.ts'],
    rules: {
      'no-restricted-imports': crossLayer([
        '~/application',
        '~/presentation',
        '~/infrastructure/adapters',
      ]),
    },
  },
  {
    // Тест адаптера имеет право импортировать сам адаптер — иначе его нечем
    // проверить. Связность между РАЗНЫМИ адаптерами по-прежнему запрещена.
    files: ['src/infrastructure/adapters/**/*.test.ts'],
    rules: {
      'no-restricted-imports': crossLayer(['~/application', '~/presentation']),
    },
  },

  {
    // presentation: DOM. Редактор привязок видит адаптеров через реестр.
    files: ['src/presentation/**/*.ts'],
    rules: {
      'no-restricted-imports': crossLayer(['~/infrastructure/adapters']),
    },
  },
];
