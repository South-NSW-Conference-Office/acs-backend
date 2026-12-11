// Runs every attack script in this folder, one after another, against the real
// app on a throwaway in-memory MongoDB. Each script prints [VULNERABLE] or [ok]
// per check and exits 1 when a hole reproduces (or the script crashes).
//
//   node security/attacks/run-all.js        every script
//   node security/attacks/run-all.js 03 12  only the scripts whose names start so
//
// Exits 1 if any script did. Kept out of jest: it needs mongodb-memory-server.
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const NOISE = /WARNING: JWT_REFRESH_SECRET|DeprecationWarning|trace-deprecation/;
const only = process.argv.slice(2);
const scripts = fs
  .readdirSync(__dirname)
  .filter((f) => /^\d\d-.*\.js$/.test(f))
  .filter((f) => only.length === 0 || only.some((p) => f.startsWith(p)))
  .sort();

const failed = [];
for (const file of scripts) {
  const run = spawnSync(process.execPath, [path.join(__dirname, file)], {
    encoding: 'utf8',
  });
  const output = `${run.stdout}${run.stderr}`
    .split('\n')
    .filter((line) => !NOISE.test(line))
    .join('\n');
  process.stdout.write(`${output.trimEnd()}\nexit code: ${run.status}  (${file})\n`);
  if (run.status !== 0) failed.push(file);
}

process.stdout.write(
  failed.length
    ? `\n${failed.length} of ${scripts.length} script(s) show a hole: ${failed.join(', ')}\n`
    : `\nAll ${scripts.length} script(s) pass.\n`
);
process.exit(failed.length ? 1 : 0);
