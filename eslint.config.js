import js from '@eslint/js';
import tseslint from 'typescript-eslint';

/**
 * Границы слоёв проверяются линтером, а не договорённостью.
 *
 * Направление импортов:
 *   domain        ← никто (чистые функции, ноль зависимостей от слоёв)
 *   application   ← domain, infrastructure
 *   infrastructure← domain
 *   presentation  ← domain, application, infrastructure
 *
 * Обратных рёбер нет: infrastructure не знает про application (иначе цикл),
 * domain не знает ни про кого.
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
    // application: оркестрация режимов. Без DOM.
    files: ['src/application/**/*.ts'],
    rules: {
      'no-restricted-imports': crossLayer(['~/presentation']),
      'no-console': 'error',
    },
  },
  {
    files: ['src/application/**/*.test.ts'],
    rules: { 'no-console': 'off' },
  },

  {
    // infrastructure: браузерные API живут только здесь.
    files: ['src/infrastructure/**/*.ts'],
    rules: {
      'no-restricted-imports': crossLayer(['~/application', '~/presentation']),
    },
  },
];
