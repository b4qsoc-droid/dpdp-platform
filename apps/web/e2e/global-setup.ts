/**
 * Starts the background worker (outbox relay, notifications) for the run, so the notification
 * assertions exercise the real pipeline. The web server is started by Playwright's `webServer`.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serverEnv } from './env';

const workerDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../worker');

export default async function globalSetup() {
  const child: ChildProcess = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], {
    cwd: workerDir,
    env: { ...process.env, ...serverEnv(), NODE_ENV: 'test' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let started = false;
  const ready = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('the worker did not start within 30 s')),
      30_000,
    );
    child.stdout?.on('data', (chunk: Buffer) => {
      if (!started && chunk.toString().includes('worker_started')) {
        started = true;
        clearTimeout(timer);
        resolve();
      }
    });
    child.stderr?.on('data', () => undefined);
    child.on('exit', (code) => {
      clearTimeout(timer);
      if (!started) reject(new Error(`the worker exited early (code ${code})`));
    });
  });
  await ready;
  return async () => {
    child.kill();
  };
}
