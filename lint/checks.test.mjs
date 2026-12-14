// Each check must fail on a folder that has its bug and pass on one that doesn't.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CHECKS } from './checks.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const folders = [];
after(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

const folderWith = (files) => {
  const folder = mkdtempSync(path.join(tmpdir(), 'acs-check-'));
  folders.push(folder);
  spawnSync('git', ['init', '-q'], { cwd: folder });
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
    writeFileSync(path.join(folder, name), text);
  }
  return folder;
};

const run = (name, folder) => CHECKS.find((check) => check.name === name).run(folder);

const GUARDS = `name: Guards
on:
  pull_request:
permissions:
  contents: read
jobs:
  guards:
    runs-on: \${{ fromJSON(vars.CI_RUNNER || '"ubuntu-latest"') }}
    steps:
      - uses: actions/setup-node@v4
        with:
          cache: \${{ !vars.CI_RUNNER && 'npm' || '' }}
      - run: npm run guards
`;

describe('tests-tracked', () => {
  it('fails when .gitignore hides __tests__/ or *.test.js', () => {
    assert.equal(run('tests-tracked', folderWith({ '.gitignore': '__tests__/\n' })).length, 3);
    assert.equal(run('tests-tracked', folderWith({ '.gitignore': 'node_modules/\n*.test.js\n' })).length, 2);
  });
  it('passes when tests are not ignored, or un-ignored again', () => {
    assert.deepEqual(run('tests-tracked', folderWith({ '.gitignore': 'node_modules/\ncoverage/\n' })), []);
    assert.deepEqual(run('tests-tracked', folderWith({ '.gitignore': '*.test.js\n!*.test.js\n' })), []);
  });
});

describe('deploy-never-cancels', () => {
  const deploy = (cancel) => `concurrency:\n  group: deploy-\${{ github.ref }}\n  cancel-in-progress: ${cancel}\n`;
  it('fails when a deploy workflow cancels a running deploy', () => {
    const problems = run('deploy-never-cancels', folderWith({ '.github/workflows/docker-deploy.yml': deploy('true') }));
    assert.equal(problems.length, 1);
    assert.match(problems[0], /docker-deploy\.yml:3/);
  });
  it('passes when deploys queue, and ignores PR workflows', () => {
    const folder = folderWith({
      '.github/workflows/docker-deploy.yml': deploy('false'),
      '.github/workflows/guards.yml': deploy('true'),
    });
    assert.deepEqual(run('deploy-never-cancels', folder), []);
  });
});

describe('ci-runner-safe', () => {
  const guards = (text) => run('ci-runner-safe', folderWith({ '.github/workflows/guards.yml': text }));
  it('passes on a read-only workflow that only uses GITHUB_TOKEN', () => {
    assert.deepEqual(guards(GUARDS + '        env:\n          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}\n'), []);
  });
  it('fails on a secret, a deploy environment, write access, pull_request_target or the npm cache', () => {
    assert.equal(guards(GUARDS + '        env:\n          MONGO_URI: ${{ secrets.MONGO_URI }}\n').length, 1);
    assert.equal(guards(GUARDS.replace('    steps:', '    environment: production\n    steps:')).length, 1);
    assert.equal(guards(GUARDS.replace('contents: read', 'contents: write')).length, 1);
    assert.equal(guards(GUARDS.replace('pull_request:', 'pull_request_target:')).length, 1);
    assert.equal(guards(GUARDS.replace("${{ !vars.CI_RUNNER && 'npm' || '' }}", 'npm')).length, 1);
  });
  it('fails on a secret in any syntax, and on a variable named like a credential', () => {
    const leaks = ["${{ secrets['RELEASE_TOKEN'] }}", '${{ toJSON(secrets) }}', '${{ vars.VPS_SSH_KEY }}', "${{ vars['DEPLOY_TOKEN'] }}", '${{ toJSON(vars) }}'];
    for (const leak of leaks) assert.equal(guards(GUARDS + `        env:\n          T: ${leak}\n`).length, 1, leak);
    assert.equal(guards(GUARDS.replace('    steps:', '    secrets: inherit\n    steps:')).length, 1, 'secrets: inherit');
  });
  it('fails when another workflow runs on the CI runner', () => {
    const problems = run('ci-runner-safe', folderWith({ '.github/workflows/red-alert.yml': GUARDS }));
    assert.equal(problems.length, 1);
    assert.match(problems[0], /red-alert\.yml names the CI runner/);
  });
});

describe('this repo', () => {
  for (const check of CHECKS) {
    it(`passes ${check.name}`, () => assert.deepEqual(check.run(repoRoot), []));
  }
});
