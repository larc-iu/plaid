import js from '@eslint/js';
import globals from 'globals';

// The flat config the apps use, without their React rules: nothing here is a
// component. The package has its own eslint, as plaid-ui does, because ESLint
// 10 lints no file outside its config's directory. Its tests run under
// plaid-igt's vitest (see README.md).
export default [
  { ignores: ['dist', 'node_modules'] },
  {
    files: ['**/*.{js,mjs}'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: { ...globals.browser, ...globals.node },
      parserOptions: { ecmaVersion: 'latest', sourceType: 'module' },
    },
    rules: {
      ...js.configs.recommended.rules,
      'no-unused-vars': ['warn', { varsIgnorePattern: '^_', argsIgnorePattern: '^_' }],
    },
  },
];
