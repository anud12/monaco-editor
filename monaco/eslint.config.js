import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/explicit-function-return-type': 'error',
    },
    languageOptions: { globals: { self: 'readonly', document: 'readonly', CSS: 'readonly', getComputedStyle: 'readonly', MutationObserver: 'readonly' } },
  },
  {
    files: ['desktop/**/*.ts'],
    rules: { '@typescript-eslint/no-explicit-any': 'error', '@typescript-eslint/explicit-function-return-type': 'error' },
    languageOptions: { globals: { process: 'readonly', __dirname: 'readonly' } },
  },
);
