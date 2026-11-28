import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';

/**
 * Run a one-shot workspace command before starting concurrent watchers so
 * @paypilot/shared dist outputs exist for server startup.
 */
function runOnce(args) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(npmCmd, args, { stdio: 'inherit' });
    child.on('exit', (code) => {
      if (code === 0) {
        resolvePromise();
      } else {
        rejectPromise(new Error(`Command "npm ${args.join(' ')}" exited with ${String(code)}`));
      }
    });
  });
}

async function main() {
  if (!existsSync(resolve('shared/dist/index.js'))) {
    await runOnce(['run', 'build', '-w', 'shared']);
  }

  const children = [
    spawn(npmCmd, ['run', 'dev', '-w', 'shared'], { stdio: 'inherit' }),
    spawn(npmCmd, ['run', 'dev', '-w', 'server'], { stdio: 'inherit' }),
    spawn(npmCmd, ['run', 'dev', '-w', 'client'], { stdio: 'inherit' }),
  ];

  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const child of children) {
      if (!child.killed) {
        child.kill(signal);
      }
    }
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  for (const child of children) {
    child.on('exit', (code) => {
      if (!shuttingDown && code && code !== 0) {
        shutdown('SIGTERM');
        process.exitCode = code;
      }
    });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
