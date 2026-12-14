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

describe('production-from-main', () => {
  const deploy = (guard) =>
    `on:\n  push:\n    branches: [main]\n  workflow_dispatch:\njobs:\n  build-and-push:\n${guard}    runs-on: ubuntu-latest\n  deploy:\n    if: >-\n      github.ref == 'refs/heads/main'\n      && (vars.HOST == 'gcp' || vars.HOST == 'both')\n    runs-on: ubuntu-latest\n`;
  const problems = (files) => run('production-from-main', folderWith(files));
  it('fails when a production deploy job runs from any branch', () => {
    const found = problems({ '.github/workflows/docker-deploy.yml': deploy('') });
    assert.equal(found.length, 1);
    assert.match(found[0], /docker-deploy\.yml:6 job build-and-push/);
    assert.equal(problems({ '.github/workflows/docker-deploy.yml': deploy("    if: vars.HOST != 'gcp'\n") }).length, 1);
    assert.equal(problems({ '.github/workflows/release.yml': deploy('').replace('  push:\n    branches: [main]\n', '') }).length, 1);
  });
  it('fails when || lets the job run from another branch anyway', () => {
    const guard = "    if: github.ref == 'refs/heads/main' || github.event_name == 'workflow_dispatch'\n";
    assert.equal(problems({ '.github/workflows/docker-deploy.yml': deploy(guard) }).length, 1);
  });
  it('passes when every job is main-only, and leaves staging deploys alone', () => {
    const folder = {
      '.github/workflows/docker-deploy.yml': deploy("    if: ${{ github.ref == 'refs/heads/main' && vars.HOST != 'gcp' }}\n"),
      '.github/workflows/docker-deploy-staging.yml': deploy('').replace('[main]', '[staging]'),
    };
    assert.deepEqual(problems(folder), []);
  });
});

describe('actions-pinned', () => {
  const steps = (...actions) => `jobs:\n  deploy:\n    steps:\n${actions.map((action) => `      - uses: ${action}\n`).join('')}`;
  const problems = (text) => run('actions-pinned', folderWith({ '.github/workflows/docker-deploy-staging.yml': text }));
  it('fails on a third-party action used by tag', () => {
    const found = problems(steps('actions/checkout@v4', 'appleboy/ssh-action@v1.0.3', 'docker/login-action@v3'));
    assert.equal(found.length, 2);
    assert.match(found[0], /docker-deploy-staging\.yml:5 runs appleboy\/ssh-action@v1\.0\.3 by tag/);
  });
  it("passes GitHub's own actions by tag, local actions, and third-party actions pinned to a commit", () => {
    const pinned = steps(
      'actions/checkout@v4',
      'github/codeql-action/init@v3',
      './.github/actions/setup',
      'appleboy/ssh-action@029f5b4aeeeb58fdfe1410a5d17f967dacf36262 # v1.0.3',
      `docker://alpine@sha256:${'a'.repeat(64)}`
    );
    assert.deepEqual(problems(pinned), []);
  });
});

describe('dockerfile-uses-lock', () => {
  const problems = (text) => run('dockerfile-uses-lock', folderWith({ Dockerfile: `FROM node:20-bullseye-slim\nWORKDIR /app\n${text}` }));
  it('fails on npm install, or on npm ci before the lock file is copied', () => {
    const found = problems('COPY package.json ./\nRUN npm install --legacy-peer-deps\n');
    assert.equal(found.length, 1);
    assert.match(found[0], /^Dockerfile:4 installs with npm install/);
    assert.equal(problems('COPY package.json ./\nRUN npm ci\n').length, 1);
    assert.equal(problems('COPY package.json package-lock.json ./\nRUN npm install -g npm@11 && \\\n    npm i --omit=dev\n').length, 1);
  });
  it('passes npm ci after the lock file is copied, and a global npm upgrade', () => {
    assert.deepEqual(problems('COPY package.json package-lock.json ./\nRUN npm install -g npm@11 && npm ci --omit=dev\n'), []);
    assert.deepEqual(problems('COPY package.json package-lock.json* ./\nRUN npm ci\n'), []);
    assert.deepEqual(problems('COPY . .\nRUN npm ci && npm run build\n'), []);
  });
});

describe('no-inline-passwords', () => {
  const problems = (files) => run('no-inline-passwords', folderWith(files));
  // Built from parts, so this file holds no password itself.
  const address = (scheme, user, password, host) => `${scheme}://${user}:${password}@${host}`;
  it('fails on a connection string with its password inline, and never prints the password', () => {
    const found = problems({
      'migrations/x.js': `const MONGO_URI = process.env.MONGO_URI ||\n  '${address('mongodb+srv', 'admin', 's3cretPass', 'cluster0.example.net/db')}';\n`,
      'config/queue.js': `module.exports = { url: '${address('amqps', 'worker', 'hunter2', 'mq.example.net')}' };\n`,
      'docs/cache.md': `REDIS_URL=${address('redis', '', 'topsecret', 'cache:6379')}\nDATABASE_URL=${address('postgresql', 'app', 'pw123', 'db/app')}\n`,
    });
    assert.equal(found.length, 4, found.join('\n'));
    assert.match(found[0], /^config\/queue\.js:1 holds the password of a amqps:\/\/ address/);
    assert.ok(found.some((problem) => problem.startsWith('migrations/x.js:2 holds the password of a mongodb+srv:// address')), found.join('\n'));
    for (const secret of ['s3cretPass', 'hunter2', 'topsecret', 'pw123']) assert.ok(!found.join('\n').includes(secret), secret);
  });
  it('passes placeholders and addresses read from the environment', () => {
    const found = problems({
      'deploy/env.example': `MONGO_URI=${address('mongodb', 'adminbem', 'CHANGEME', 'host:27017/db')}\nREDIS_URL=redis://cache:6379\n`,
      'README.md': `MONGO_URI=${address('mongodb', 'acs_app', '<password>', '10.0.0.3:27017/db')}\n`,
      'config/db.js': 'const uri = process.env.MONGO_URI;\nconst built = `mongodb://${user}:${password}@db`;\n',
    });
    assert.deepEqual(found, []);
  });
});

describe('this repo', () => {
  for (const check of CHECKS) {
    it(`passes ${check.name}`, () => assert.deepEqual(check.run(repoRoot), []));
  }
});
