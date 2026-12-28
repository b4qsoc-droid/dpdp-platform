/**
 * No log line of a password reset holds the address, the reset token or a password: not ours (JSON on
 * stdout), not Better Auth's (console), for a real account, an unknown address, a wrong token and a
 * completed reset. The other test files log at `warn` (vitest.config.ts); this one needs every line, so
 * it sets `debug` before the server, and with it the logger, is loaded.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

process.env.LOG_LEVEL = 'debug';
const {
  Browser,
  PASSWORD,
  createTestServer,
  extractUrl,
  signUpVerifiedAndSignIn,
  uniqueEmail,
  waitForEmail,
} = await import('./support/helpers.js');

let server: ReturnType<typeof createTestServer>;

beforeAll(() => {
  server = createTestServer();
});

afterAll(async () => {
  await server.close();
});

/** Everything written while `run` runs. Output still goes through; it is only recorded. */
async function capturedOutput(run: () => Promise<void>): Promise<string> {
  const spies = [
    vi.spyOn(process.stdout, 'write'),
    vi.spyOn(process.stderr, 'write'),
    ...(['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m)),
  ];
  try {
    await run();
    // Read before restoring: mockRestore() also clears the recorded calls.
    return spies
      .flatMap((spy) => spy.mock.calls.map((args) => args.map((a) => String(a)).join(' ')))
      .join('\n');
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
}

it('logs ids and route templates only, never the address, token or password', async () => {
  const email = uniqueEmail('reset-logs');
  const unknown = uniqueEmail('reset-logs-nobody');
  await signUpVerifiedAndSignIn(new Browser(server), email);
  const anon = new Browser(server);
  const newPassword = 'logged-nowhere-passphrase-64';
  const wrongPassword = 'also-logged-nowhere-passphrase-19';
  let token = '';

  const output = await capturedOutput(async () => {
    expect(
      (await anon.json('/api/auth/request-password-reset', { body: { email: unknown } })).status,
    ).toBe(200);
    expect((await anon.json('/api/auth/request-password-reset', { body: { email } })).status).toBe(
      200,
    );
    token = extractUrl(await waitForEmail(email, 'Reset your')).searchParams.get('token')!;
    expect(
      (
        await anon.json('/api/auth/reset-password', {
          body: { token: `${token.slice(0, -4)}AAAA`, newPassword: wrongPassword },
        })
      ).status,
    ).toBe(400);
    expect(
      (await anon.json('/api/auth/reset-password', { body: { token, newPassword } })).status,
    ).toBe(200);
  });

  // The capture saw the request lines and the completed reset, so the checks below have lines to read.
  expect(output).toContain('"route":"/api/auth/*"');
  expect(output).toContain('password_reset_completed');
  for (const value of [
    email,
    unknown,
    token,
    token.slice(0, -4),
    newPassword,
    wrongPassword,
    PASSWORD,
  ]) {
    expect(output).not.toContain(value);
  }
});
