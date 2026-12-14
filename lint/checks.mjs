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

// Each job's name, line and `if:`, read from the two-space `jobs:` block these workflows use.
function jobsOf(text) {
  const lines = text.split(/\r?\n/);
  const jobs = [];
  let inJobs = false;
  lines.forEach((line, index) => {
    if (/^\S/.test(line)) inJobs = /^jobs:/.test(line);
    const job = inJobs && line.match(/^ {2}([\w-]+):/);
    if (job) jobs.push({ name: job[1], line: index + 1, condition: '' });
    const condition = inJobs && jobs.length > 0 && line.match(/^ {4}if:\s*(.*)$/);
    if (!condition) return;
    let text = condition[1];
    for (let next = index + 1; /^ {6,}\S/.test(lines[next] ?? ''); next++) text += ` ${lines[next].trim()}`;
    jobs.at(-1).condition = text.replace(/^[>|][-+]?\s*/, '');
  });
  return jobs;
}

// "Run workflow" starts a workflow from any branch, so a job that publishes or deploys production
// must check the branch itself: github.ref == 'refs/heads/main', joined to the rest by && only.
const MAIN_ONLY = "github.ref == 'refs/heads/main'";
function isMainOnly(condition) {
  let top = condition.replace(/^\$\{\{|\}\}$/g, '').replace(/\s+/g, ' ').trim();
  while (/\([^()]*\)/.test(top)) top = top.replace(/\([^()]*\)/g, 'x');
  return (top === MAIN_ONLY || top.startsWith(`${MAIN_ONLY} &&`)) && !top.includes('||');
}

const onBlock = (text) => text.match(/^on:.*(?:\r?\n(?:[ \t].*|[ \t]*(?=\r?\n)))*/m)?.[0] ?? '';
const publishesProduction = ({ name, text }) => name === 'release.yml' || (name.includes('deploy') && /\bmain\b/.test(onBlock(text)));

function checkProductionFromMain(repo) {
  return workflows(repo)
    .filter(publishesProduction)
    .flatMap(({ name, text }) =>
      jobsOf(text)
        .filter((job) => !isMainOnly(job.condition))
        .map(
          (job) =>
            `.github/workflows/${name}:${job.line} job ${job.name} runs from whatever branch "Run workflow" picks, and publishes or deploys production. Fix: start its if: with ${MAIN_ONLY}, joined to any other condition with &&`
        )
    );
}

// A third-party action runs with the job's token and secrets, and its owner can move a tag to new
// code. Only GitHub's own actions may go by tag; every other one is pinned to a commit.
const GITHUB_OWNED = /^(actions|github)\//;
const PINNED = /@([0-9a-f]{40}|sha256:[0-9a-f]{64})$/;

function checkActionsPinned(repo) {
  return workflows(repo).flatMap(({ name, text }) =>
    [...text.matchAll(/^[ \t]*(?:-[ \t]*)?uses:[ \t]*['"]?([^\s'"#]+)/gm)]
      .filter(([, action]) => !action.startsWith('./') && !GITHUB_OWNED.test(action) && !PINNED.test(action))
      .map(
        (hit) =>
          `.github/workflows/${name}:${lineOf(text, hit.index)} runs ${hit[1]} by tag, so whoever moves the tag runs code with this job's token. Fix: pin the tag's full commit SHA and name the tag in a comment (uses: owner/action@<sha> # v1.2.3)`
      )
  );
}

// Tracked files plus new ones git would add, so a check sees a file before its first commit.
function repoFiles(repo) {
  const result = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: repo, encoding: 'utf8' });
  if (result.status !== 0 || result.error) throw new Error(`git ls-files failed: ${result.stderr || result.error}`);
  return [...new Set(result.stdout.split('\0'))].filter((file) => file && existsSync(path.join(repo, file)));
}

// npm install resolves versions afresh and ignores package-lock.json; npm ci installs exactly the lock.
function checkDockerfileUsesLock(repo) {
  const problems = [];
  for (const file of repoFiles(repo).filter((name) => /(^|\/)Dockerfile[^/]*$|\.dockerfile$/i.test(name))) {
    let lockCopied = false;
    let inRun = false;
    readFileSync(path.join(repo, file), 'utf8')
      .split(/\r?\n/)
      .forEach((line, index) => {
        if (/^\s*COPY\s+(?:--\S+\s+)*(?:.*\bpackage-lock\.json\b|\.\/?\s)/i.test(line)) lockCopied = true;
        inRun = inRun || /^\s*RUN\s/i.test(line);
        if (inRun) {
          for (const command of line.split(/&&|\|\||;/)) {
            const where = `${file}:${index + 1}`;
            if (/\bnpm\s+(install|i|add|update)\b/.test(command) && !/\s(-g|--global)\b/.test(command)) {
              problems.push(`${where} installs with npm install, which ignores package-lock.json, so the image gets versions nothing tested. Fix: COPY package.json package-lock.json ./ then RUN npm ci`);
            } else if (/\bnpm\s+ci\b/.test(command) && !lockCopied) {
              problems.push(`${where} runs npm ci before package-lock.json is copied in. Fix: COPY package.json package-lock.json ./ first`);
            }
          }
        }
        inRun = inRun && /\\\s*$/.test(line);
      });
  }
  return problems;
}

// A connection string with its password inline hands it to everyone who reads the repo, its
// history or an image built from it. A placeholder (<password>, ${MONGO_PASSWORD}, CHANGEME) is fine.
// Problems name the file and line only, never the password.
const INLINE_PASSWORD = /\b(mongodb(?:\+srv)?|postgres(?:ql)?|rediss?|amqps?|smtps?):\/\/[^\s:@/'"`]*:([^\s@/'"`]+)@/gi;
const PLACEHOLDER = /^(?:<[^<>]*>|\$\{?\w+\}?|\*+|change_?me)$/i;

function checkNoInlinePasswords(repo) {
  const problems = [];
  for (const file of repoFiles(repo)) {
    const text = readFileSync(path.join(repo, file), 'utf8');
    if (text.includes('\0')) continue;
    for (const hit of text.matchAll(INLINE_PASSWORD)) {
      if (PLACEHOLDER.test(hit[2])) continue;
      problems.push(`${file}:${lineOf(text, hit.index)} holds the password of a ${hit[1]}:// address. Fix: read the address from the environment, and change the password: git history and built images keep it`);
    }
  }
  return problems;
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
  { name: 'production-from-main', bug: '"Run workflow" on any branch republished :latest and redeployed production from that branch', run: checkProductionFromMain },
  { name: 'actions-pinned', bug: 'Deploy workflows ran third-party actions by tag, which their owners can move to new code', run: checkActionsPinned },
  { name: 'dockerfile-uses-lock', bug: "The public site's image ran npm install without package-lock.json, so production got untested versions", run: checkDockerfileUsesLock },
  { name: 'no-inline-passwords', bug: 'A migration held the MongoDB Atlas user and password, in git and in every backend image', run: checkNoInlinePasswords },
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
