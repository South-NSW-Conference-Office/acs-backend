const { spawnSync } = require('child_process');
const path = require('path');

// middleware/errorHandler.js registered its own unhandledRejection and
// uncaughtException listeners when it was first required, and each one called
// process.exit(1) straight away without logging anything. routes/users.js
// requires that file, so app.js loaded those listeners before index.js added the
// ones that log the error. Node runs listeners in the order they were added, so
// the silent one ran first and ended the process. Every crash of the API left
// no log line.
//
// Each case runs in a child process, because the point is whether the process
// stays alive long enough for the listener that logs.

const ERROR_HANDLER = path.join(__dirname, '..', 'middleware', 'errorHandler');

function runAfterRequiringErrorHandler(event, trigger) {
  const script = `
    require(${JSON.stringify(ERROR_HANDLER)});
    process.on(${JSON.stringify(event)}, () => {
      process.stdout.write('logged');
      process.exit(1);
    });
    ${trigger}
  `;
  return spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' });
}

describe('requiring middleware/errorHandler', () => {
  it('lets the app log an unhandled promise rejection', () => {
    const child = runAfterRequiringErrorHandler(
      'unhandledRejection',
      "Promise.reject(new Error('boom'));"
    );

    expect(child.stdout).toBe('logged');
  });

  it('lets the app log an uncaught exception', () => {
    const child = runAfterRequiringErrorHandler(
      'uncaughtException',
      "setTimeout(() => { throw new Error('boom'); });"
    );

    expect(child.stdout).toBe('logged');
  });
});
