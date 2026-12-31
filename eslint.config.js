import tseslint from 'typescript-eslint';

export default [
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/.output/**',
      '**/.wxt/**',
      '**/gui/dist/**',
      '**/extension/.output/**',
      '**/coverage/**',
    ],
  },
  {
    files: ['**/*.js', '**/*.mjs', '**/*.cjs', '**/*.jsx'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
    },
    rules: {
      'no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-console': 'off',
    },
  },
  {
    files: ['src/**/*.js'],
    ignores: ['src/lib/exec.js'],
    rules: {
      'no-restricted-imports': ['error', { name: 'execa', message: 'Import execa from src/lib/exec.js: on Windows a program in the project folder would run instead of the tool.' }],
      'no-restricted-syntax': ['error', { selector: "ImportExpression[source.value='execa']", message: 'Import execa from src/lib/exec.js.' }],
    },
  },
  ...tseslint.configs.recommended.map((config) => ({
    ...config,
    files: ['**/*.ts', '**/*.tsx'],
  })),
  {
    files: ['**/*.ts', '**/*.tsx'],
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-expressions': 'off',
      'no-console': 'off',
    },
  },
  {
    // GUARD(test: test/repo-tools-guards.test.js::the linter keeps session access out of feature and UI code): the session id must never reach page code
    files: ['extension/features/**/*.ts', 'extension/ui/**/*.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'MemberExpression[object.name="chrome"][property.name="cookies"]',
          message:
            'chrome.cookies is worker-only. Feature/UI code must call the Salesforce API through the sfApiFetch worker route so the sid never reaches the page.',
        },
        {
          selector: 'MemberExpression[object.name="chrome"][property.name="identity"]',
          message:
            'chrome.identity is worker-only. The sign-in runs in the background worker so the access token never reaches the page.',
        },
        {
          selector: 'Identifier[name="getSidForUrls"]',
          message:
            'getSidForUrls exposes the sid to the page. Route Salesforce calls through the sfApiFetch worker proxy instead.',
        },
        {
          selector: 'Literal[value="getSidForUrls"]',
          message:
            'getSidForUrls exposes the sid to the page. Route Salesforce calls through the sfApiFetch worker proxy instead.',
        },
        {
          selector: 'Identifier[name="getSessionDetails"]',
          message:
            'getSessionDetails exposed the sid to the page and was removed in P0-4 PR2. Stream via the sfApiStream Port instead.',
        },
      ],
    },
  },
];
