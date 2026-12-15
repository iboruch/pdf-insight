import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist', 'node_modules', '.wrangler', 'coverage'] },
  {
    files: ['**/*.ts'],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    rules: {
      // This code holds the API key: nothing may be logged, and types must not be bypassed.
      'no-console': 'error',
      '@typescript-eslint/no-explicit-any': 'error',
    },
  },
  prettier,
);
