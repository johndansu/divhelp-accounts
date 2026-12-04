import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// Money is bigint kobo (CLAUDE.md rule 1). These catch the usual ways a float sneaks in.
const MONEY_MESSAGE =
  'Money is bigint kobo. Never use floats: use parseNaira() / formatNaira() from @divhelp/shared.';

const moneyRules = {
  'no-restricted-globals': ['error', { name: 'parseFloat', message: MONEY_MESSAGE }],
  'no-restricted-properties': [
    'error',
    { object: 'Number', property: 'parseFloat', message: MONEY_MESSAGE },
  ],
  'no-restricted-syntax': [
    'error',
    { selector: "CallExpression[callee.name='Number']", message: MONEY_MESSAGE },
    { selector: "NewExpression[callee.name='Number']", message: MONEY_MESSAGE },
    { selector: "CallExpression[callee.property.name='toFixed']", message: MONEY_MESSAGE },
  ],
};

export default defineConfig([
  {
    ignores: [
      '**/dist/**',
      '**/dev-dist/**',
      '**/node_modules/**',
      '**/coverage/**',
      '**/playwright-report/**',
      '**/test-results/**',
      '**/.turbo/**',
    ],
  },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    languageOptions: {
      globals: { ...globals.node, ...globals.browser },
    },
  },
  {
    files: ['packages/accounting/**/*.ts', 'packages/shared/**/*.ts'],
    rules: moneyRules,
  },
]);
