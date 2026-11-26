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
 * Отдельное правило: **реестр** (`src/application/registry.ts`) — единственное
 * место, которому положено знать про адаптеры. Обратное неверно: адаптер
 * реестр не импортирует (это создало бы цикл), он только объявляет свои
 * каналы и отдаёт оси/триггеры.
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
    // public — локальные активы MediaPipe (wasm и модель): сгенерированный
    // код, линтеру не подчиняется и линтеру не нужен.
    ignores: ['dist/**', 'node_modules/**', 'coverage/**', 'public/**'],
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
    //
    // Запрет на браузерные часы и случайность — не формальность: домен
    // получает время аргументом (мс аудио-часов сценария), и любая
    // «внутренняя» метка времени сделала бы квантование и оценку попадания
    // непроверяемыми: два прогона дали бы разный результат.
    files: ['src/domain/**/*.ts'],
    rules: {
      'no-restricted-imports': crossLayer([
        '~/application',
        '~/infrastructure',
        '~/presentation',
      ]),
      'no-console': 'error',
      'no-restricted-globals': [
        'error',
        { name: 'window', message: 'домен не знает про окно браузера' },
        { name: 'document', message: 'домен не знает про DOM' },
        { name: 'navigator', message: 'домен не знает про браузер' },
        { name: 'localStorage', message: 'домен не знает про хранилище' },
        { name: 'sessionStorage', message: 'домен не знает про хранилище' },
        { name: 'AudioContext', message: 'домен не знает про Web Audio' },
        { name: 'AnalyserNode', message: 'домен не знает про Web Audio' },
        { name: 'MediaStream', message: 'домен не знает про Web Audio' },
        { name: 'Worker', message: 'домен не знает про Web Workers' },
        { name: 'requestAnimationFrame', message: 'домен не знает про браузерный цикл кадров' },
        { name: 'setTimeout', message: 'домен не знает про таймеры' },
        { name: 'setInterval', message: 'домен не знает про таймеры' },
        { name: 'fetch', message: 'домен не ходит в сеть' },
      ],
      'no-restricted-properties': [
        'error',
        {
          object: 'Date',
          property: 'now',
          message: 'время в домен приходит аргументом (мс аудио-часов сценария)',
        },
        {
          object: 'performance',
          property: 'now',
          message: 'время в домен приходит аргументом (мс аудио-часов сценария)',
        },
        {
          object: 'Math',
          property: 'random',
          message: 'случайность в домене делает тесты непроверяемыми',
        },
      ],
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
