import js from '@eslint/js';
import globals from 'globals';
import { plugin, ruleConfig } from './lint/rules.mjs';

export default [
  { ignores: ['node_modules/**', 'logs/**', 'uploads/**', 'coverage/**'] },
  js.configs.recommended,
  {
    files: ['**/*.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'commonjs',
      globals: { ...globals.node, ...globals.jest },
    },
    plugins: { acs: plugin },
    rules: ruleConfig,
  },
  {
    files: ['**/*.mjs'],
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module', globals: globals.node },
  },
  {
    rules: {
      'no-console': 'warn',
      'no-unused-vars': ['warn', { caughtErrors: 'none' }],
      'prefer-const': 'warn',
      'no-var': 'warn',
      'no-undef': 'error', // 3ae9066, see lint/BUG-RULES.md
      'no-useless-escape': 'warn',
    },
  },
  { files: ['lint/checks.mjs'], rules: { 'no-console': 'off' } },
];
