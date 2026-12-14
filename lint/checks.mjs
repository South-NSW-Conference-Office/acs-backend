// Bug checks ESLint can't express. `node lint/checks.mjs [name...]` runs all (or the named) checks.
// Register: lint/BUG-RULES.md.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const TEST_PATHS = ['__tests__/x.test.js', '__tests__/testEnv.js', '__tests__/helpers/x.js', 'routes/x.test.js', 'lint/x.test.mjs'];

function checkTestsTracked(repo) {
  const result = spawnSync('git', ['check-ignore', '--no-index', '-v', ...TEST_PATHS], { cwd: repo, encoding: 'utf8' });
  if (result.status === 128 || result.error) return [`git check-ignore failed: ${result.stderr || result.error}. Fix: run it inside the repo`];
  // Lines are "<source>:<line>:<pattern>\t<path>". A "!pattern" un-ignores; an absolute source is
  // this machine's global excludes file, which is not in the repo.
  return result.stdout
    .split('\n')
    .map((line) => line.match(/^(.*?):(\d+):(.*)\t(.*)$/))
    .filter((hit) => hit && !hit[3].startsWith('!') && !path.isAbsolute(hit[1]))
    .map(([, source, line, pattern, file]) => `${file} is hidden by ${source}:${line} (${pattern}), so tests never reach git or CI. Fix: remove that pattern`);
}

const workflows = (repo) => {
  const dir = path.join(repo, '.github/workflows');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => /\.ya?ml$/.test(name))
    .map((name) => ({ name, text: readFileSync(path.join(dir, name), 'utf8') }));
};

const lineOf = (text, index) => text.slice(0, index).split('\n').length;

function checkDeployNeverCancels(repo) {
  return workflows(repo)
    .filter(({ name }) => name.includes('deploy'))
    .flatMap(({ name, text }) =>
      [...text.matchAll(/^\s*cancel-in-progress:\s*['"]?true\b/gm)].map(
        (hit) => `.github/workflows/${name}:${lineOf(text, hit.index)} cancels a running deploy when the next merge lands, leaving it half done. Fix: set cancel-in-progress: false so deploys queue`
      )
    );
}

// Jobs in these files run on the morpheus runner when the CI_RUNNER variable is set, and they run PR code.
const CI_RUNNER_WORKFLOWS = ['guards.yml', 'test.yml'];
const CI_RUNNER = /vars\.CI_RUNNER|morpheus-ci/;
// A workflow reads secrets and variables only inside ${{ }}, in any syntax: secrets.X, secrets['X'], toJSON(secrets).
const inExpression = (pattern) => new RegExp(String.raw`\$\{\{(?:(?!\}\})[\s\S])*?` + pattern.source + String.raw`[\s\S]*?\}\}`, 'i');
const CREDENTIAL_NAME = /KEY|TOKEN|SECRET|PASS|CREDENTIAL/;
const CI_RUNNER_FORBIDDEN = [
  [inExpression(/\bsecrets\b(?!\.GITHUB_TOKEN\b)/), 'uses a secret', 'pass a harmless placeholder instead'],
  [/^\s*secrets:/m, 'hands secrets to another workflow', 'pass none'],
  [
    inExpression(new RegExp(String.raw`\bvars\b(?!\.(?![\w-]*(?:${CREDENTIAL_NAME.source}))[\w-]+\b)`)),
    'reads a variable that may hold a credential',
    'read only vars.<NAME> with no KEY, TOKEN, SECRET, PASS or CREDENTIAL in the name, and keep credentials in deploy-only secrets',
  ],
  [/^\s*environment:/m, 'uses a deploy environment', 'deploy from a push-only workflow'],
  [/pull_request_target/, 'runs on pull_request_target, which hands PR code a write token', 'use pull_request'],
  [/:\s*write\b/, 'asks for write permission', 'keep permissions read-only'],
  [/^\s*cache:\s*['"]?npm\b/m, "turns on GitHub's npm cache on morpheus too, where it stalls the job", "use cache: ${{ !vars.CI_RUNNER && 'npm' || '' }}"],
];

function checkCiRunnerSafe(repo) {
  const problems = [];
  for (const { name, text } of workflows(repo)) {
    if (!CI_RUNNER_WORKFLOWS.includes(name)) {
      const hit = text.match(CI_RUNNER);
      if (hit) problems.push(`.github/workflows/${name} names the CI runner (${hit[0]}). Fix: only ${CI_RUNNER_WORKFLOWS.join(', ')} may run PR code on morpheus`);
      continue;
    }
    for (const [pattern, problem, fix] of CI_RUNNER_FORBIDDEN) {
      const hit = text.match(pattern);
      if (hit) problems.push(`.github/workflows/${name} ${problem} (${hit[0].trim()}), and its jobs can run on morpheus where any PR could read it. Fix: ${fix}`);
    }
  }
  return problems;
}

export const CHECKS = [
  { name: 'tests-tracked', bug: '.gitignore listed __tests__/ and *.test.js, so no test reached git or CI', run: checkTestsTracked },
  { name: 'deploy-never-cancels', bug: 'docker-deploy*.yml cancelled a running deploy when a second merge landed', run: checkDeployNeverCancels },
  { name: 'ci-runner-safe', bug: 'PR code on the self-hosted runner must not see secrets or write access', run: checkCiRunnerSafe },
];

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const pick = process.argv.slice(2);
  const unknown = pick.filter((name) => !CHECKS.some((check) => check.name === name));
  if (unknown.length) throw new Error(`unknown check ${unknown.join(', ')}`);
  let failures = 0;
  for (const check of CHECKS.filter(({ name }) => !pick.length || pick.includes(name))) {
    for (const problem of check.run(repo)) {
      console.error(`${check.name}: ${problem}`);
      failures++;
    }
  }
  if (failures) process.exit(1);
  console.log(`bug checks passed: ${pick.join(', ') || 'all'}`);
}
