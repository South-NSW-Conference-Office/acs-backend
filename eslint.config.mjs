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
  { files: ['lint/checks.mjs', 'scripts/release-to-main.mjs'], rules: { 'no-console': 'off' } },
  // The one place that reads the super-admin flag and role, and the one list of live org assignments.
  {
    files: ['services/authorizationService.js'],
    rules: { 'acs/super-admin-via-service': 'off', 'acs/org-assignments-via-service': 'off' },
  },
  // Routes list a user's assignments to show them, expired ones included. Nothing there decides access.
  { files: ['routes/**'], rules: { 'acs/org-assignments-via-service': 'off' } },
  // The one home of sign-in and the super-admin gate.
  { files: ['middleware/auth.js', 'services/authorizationService.js'], rules: { 'acs/auth-middleware-from-auth-js': 'off' } },
  // The media library deletes its own files outright, and storageService is where that happens.
  // Its own routes check the file's owner themselves.
  {
    files: ['services/storageService.js', 'routes/media.js', 'models/MediaFile.js'],
    rules: { 'acs/release-owned-images': 'off' },
  },
  { files: ['routes/media.js'], rules: { 'acs/media-usable-by-caller': 'off' } },
  // Tests build fixtures and stub the sign-in middleware in jest.mock factories.
  // Their models are in-memory fakes (reset, docs), and fixtures list team rows.
  {
    files: ['__tests__/**'],
    rules: {
      'acs/auth-middleware-from-auth-js': 'off',
      'acs/super-admin-via-service': 'off',
      'acs/release-owned-images': 'off',
      'acs/member-exists': 'off',
      'acs/team-row-elem-match': 'off',
      'acs/team-roles-one-list': 'off',
    },
  },
  // The one list of team roles.
  { files: ['utils/teamRoles.js'], rules: { 'acs/team-roles-one-list': 'off' } },
  // The one place that decides what an email address is. Tests and attacks read fixtures by email.
  {
    files: ['utils/email.js', '__tests__/**', 'security/attacks/**'],
    rules: { 'acs/email-one-form': 'off' },
  },
  // The attack scripts print what they see and check role names in API replies.
  {
    files: ['security/attacks/**'],
    rules: { 'no-console': 'off', 'acs/super-admin-via-service': 'off' },
  },
  // Operator-run data scripts and test fixtures never carry a request's input, and the
  // fixtures plant rows the schema would refuse on purpose.
  {
    files: ['migrations/**', 'scripts/**', '__tests__/**', 'security/attacks/**'],
    rules: { 'acs/update-runs-validators': 'off' },
  },
  // Team.addMember is the primitive; whoever calls it checks canAddToTeam. Fixtures plant rows.
  {
    files: ['models/**', '__tests__/**', 'security/attacks/**'],
    rules: { 'acs/team-row-needs-can-add-to-team': 'off' },
  },
];
