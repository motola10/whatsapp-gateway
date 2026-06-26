// @ts-check
import eslint from '@eslint/js';
import eslintPluginPrettierRecommended from 'eslint-plugin-prettier/recommended';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: ['eslint.config.mjs'],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  eslintPluginPrettierRecommended,
  {
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.jest,
      },
      sourceType: 'commonjs',
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    // Safety-critical TS rules enforced as errors (TS-LINT-3, NODE-ASYNC-2, TS-TYPE-1).
    // The security posture (gate-before-enqueue, deny-by-default) depends on no dropped
    // awaits and no unchecked `any` flowing through the intake/permission paths.
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-unsafe-argument': 'error',
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unsafe-return': 'error',
      'prettier/prettier': ['error', { endOfLine: 'auto' }],
    },
  },
  {
    // Test files interact with untyped framework internals (e.g. Nest's
    // `app.getHttpServer()` is `any`). Relax the unsafe-`any` family here only —
    // `no-floating-promises` stays an error so a missing `await` can't fake a pass.
    files: ['**/*.spec.ts', 'test/**/*.ts'],
    rules: {
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off', // Jest matchers (objectContaining etc.) are typed as any
      '@typescript-eslint/unbound-method': 'off', // jest.Mocked methods are valid to pass to expect()
    },
  },
);
