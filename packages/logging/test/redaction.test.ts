/**
 * Proves that secrets and personal data never reach a log line. Every "secret" below is synthetic and
 * assembled at run time, so no key-shaped literal sits in the repository (the secret scan would
 * rightly flag one).
 */
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { REDACTED, createLogger, errorFields, redactString, redactValue } from '../src/index.js';

const hex = (bytes: number) => randomBytes(bytes).toString('hex');
const b64 = () => `Qa7${randomBytes(33).toString('base64url')}9Zx`;

const secrets = {
  awsKeyId: `${'AK'}${'IA'}${'ABCDEFGH1234567'}Z`.slice(0, 20),
  awsSecret: b64(),
  apiKey: `dpdp_live_${hex(8)}_${hex(32)}`,
  siteKey: `dpdp_site_${b64().slice(0, 30)}`,
  sessionToken: hex(24),
  bearer: hex(20),
  jwt: ['eyJ' + 'hbGciOiJIUzI1NiJ9', 'eyJ' + 'zdWIiOiJ4In0', hex(16)].join('.'),
  password: `pw-${hex(6)}`,
  email: 'someone.synthetic@example.test',
  phone: '+910000000000',
  dbPassword: hex(12),
  cookieValue: hex(16),
};

function capture() {
  const lines: string[] = [];
  const logger = createLogger({ service: 'test', level: 'debug', sink: (l) => lines.push(l) });
  return { lines, logger, text: () => lines.join('\n') };
}

function expectNoSecrets(text: string) {
  for (const [name, value] of Object.entries(secrets)) {
    expect(text, `${name} leaked`).not.toContain(value);
  }
}

describe('redaction by field name', () => {
  it('redacts credentials and personal fields whatever their value looks like', () => {
    const { logger, lines, text } = capture();
    logger.info('request_received', {
      request_id: 'req-1',
      authorization: `Bearer ${secrets.bearer}`,
      Cookie: `dpdp.session_token=${secrets.cookieValue}`,
      'set-cookie': `dpdp.session_token=${secrets.cookieValue}; HttpOnly`,
      password: secrets.password,
      api_key: secrets.apiKey,
      siteKey: secrets.siteKey,
      session_token: secrets.sessionToken,
      S3_ACCESS_KEY_ID: secrets.awsKeyId,
      S3_SECRET_ACCESS_KEY: secrets.awsSecret,
      secretAccessKey: secrets.awsSecret,
      email: secrets.email,
      phone: secrets.phone,
      ip: '203.0.113.9',
      user_agent: 'synthetic-agent/1.0',
    });
    expectNoSecrets(text());
    const line = JSON.parse(lines[0]!) as Record<string, unknown>;
    for (const key of [
      'authorization',
      'Cookie',
      'set-cookie',
      'password',
      'api_key',
      'siteKey',
      'session_token',
      'S3_ACCESS_KEY_ID',
      'S3_SECRET_ACCESS_KEY',
      'secretAccessKey',
      'email',
      'phone',
      'ip',
      'user_agent',
    ]) {
      expect(line[key], key).toBe(REDACTED);
    }
    expect(line.request_id).toBe('req-1');
  });

  it('redacts inside nested objects, arrays and Headers', () => {
    const { logger, text } = capture();
    logger.warn('upstream_failed', {
      request: {
        headers: new Headers({
          authorization: `Bearer ${secrets.bearer}`,
          cookie: `a=b; dpdp.session_token=${secrets.cookieValue}`,
          'x-request-id': 'req-2',
        }),
        users: [{ email: secrets.email, id: 'user-1' }],
      },
    });
    expectNoSecrets(text());
    expect(text()).toContain('req-2');
    expect(text()).toContain('user-1');
  });
});

describe('redaction by value shape (secrets in innocent fields and in text)', () => {
  it.each([
    ['bearer header', `Authorization: Bearer ${secrets.bearer}`],
    ['basic header', `authorization: Basic ${b64()}`],
    ['JWT', `token was ${secrets.jwt} here`],
    ['platform API key', `called with ${secrets.apiKey}`],
    ['site key', `site ${secrets.siteKey} rejected`],
    ['AWS access key id', `key ${secrets.awsKeyId} denied`],
    ['email address', `mail to ${secrets.email} failed`],
    ['cookie pair', `Cookie: dpdp.session_token=${secrets.cookieValue}`],
    [
      'database URL with password',
      `connect postgresql://dpdp_app:${secrets.dbPassword}@db.internal:5432/dpdp failed`,
    ],
    ['redis URL with password', `redis://:x@cache:6379`.replace(':x@', `:${secrets.dbPassword}@`)],
    ['long hex key', `master key ${hex(32)}`],
    ['long base64 key', `key=${b64()}`],
  ])('%s', (_name, input) => {
    const out = redactString(input);
    expectNoSecrets(out);
    expect(out).toContain(REDACTED);
    // Nothing that looks like the original secret survives.
    for (const part of input.split(/[\s:=/@]+/).filter((p) => p.length >= 32)) {
      expect(out).not.toContain(part);
    }
  });

  it('removes signed-URL credentials and signatures from S3 URLs', () => {
    const signature = hex(32);
    const url =
      `https://objects.example.test/dpdp-reports/t/abc/report.pdf?X-Amz-Algorithm=AWS4-HMAC-SHA256` +
      `&X-Amz-Credential=${secrets.awsKeyId}%2F20261218%2Fap-south-1%2Fs3%2Faws4_request` +
      `&X-Amz-Signature=${signature}&X-Amz-Security-Token=${secrets.sessionToken}`;
    const { logger, text } = capture();
    logger.info('download_issued', { url, note: `see ${url}` });
    expect(text()).not.toContain(signature);
    expect(text()).not.toContain(secrets.awsKeyId);
    expect(text()).not.toContain(secrets.sessionToken);
  });

  it('redacts password, token, code, otp, secret and email query parameters in a logged URL', () => {
    const otp = String(100000 + (randomBytes(3).readUIntBE(0, 3) % 900000));
    const code = hex(4);
    const secret = hex(6);
    // As a browser sends it: the @ of an email is percent-encoded, so the email shape alone misses it.
    const encodedEmail = encodeURIComponent(secrets.email);
    const url =
      `/sign-in?email=${encodedEmail}&password=${secrets.password}&next=%2Fworkspace` +
      `&otp=${otp}&code=${code}&secret=${secret}&token=${secrets.sessionToken}`;
    const { logger, text } = capture();
    logger.info('request', { path: url, note: `GET ${url} 200` });
    for (const value of [encodedEmail, secrets.password, otp, code, secrets.sessionToken, secret]) {
      expect(text()).not.toContain(value);
    }
    // Only the values go: the parameter names and harmless parameters stay readable. (`token` is last
    // because the cookie-pair rule also swallows whatever follows a token value: safe, but not exact.)
    expect(redactString(url)).toBe(
      `/sign-in?email=${REDACTED}&password=${REDACTED}&next=%2Fworkspace` +
        `&otp=${REDACTED}&code=${REDACTED}&secret=${REDACTED}&token=${REDACTED}`,
    );
  });

  it('redacts a secret placed in a field with an innocent name', () => {
    const { logger, text } = capture();
    logger.info('config_loaded', {
      note: secrets.apiKey,
      detail: { value: `Bearer ${secrets.bearer}` },
      list: [`password reset for ${secrets.email}`],
    });
    expectNoSecrets(text());
  });

  it('keeps ids, codes and counts readable', () => {
    const { logger, lines } = capture();
    const id = '0198f2a4-1c3e-7d2b-9a41-5b6c7d8e9f01';
    logger.info('job_done', {
      request_id: id,
      tenant_ref: id,
      queue: 'reports',
      attempt: 2,
      count: 14,
    });
    const line = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(line).toMatchObject({
      request_id: id,
      tenant_ref: id,
      queue: 'reports',
      attempt: 2,
      count: 14,
      level: 'info',
      service: 'test',
      event: 'job_done',
    });
    expect(typeof line.t).toBe('string');
  });
});

describe('errors', () => {
  it('logs the class and a machine code, never the message or the stack', () => {
    const { logger, text } = capture();
    const error = Object.assign(
      new Error(`connect failed for postgresql://u:${secrets.dbPassword}@h/d (${secrets.email})`),
      { code: 'ECONNREFUSED' },
    );
    logger.failure('database_unreachable', error, { request_id: 'req-3' });
    logger.error('wrapped', { cause: error });
    const out = text();
    expectNoSecrets(out);
    expect(out).not.toContain('connect failed');
    expect(out).not.toContain('at ');
    expect(out).toContain('ECONNREFUSED');
    expect(out).toContain('req-3');
    expect(errorFields('plain string')).toEqual({ error_name: 'string' });
  });
});

describe('logger behaviour', () => {
  it('writes one JSON object per line with request_id carried by child loggers', () => {
    const { logger, lines } = capture();
    const request = logger.child({ request_id: 'req-4' });
    request.info('http_request', { status: 200 });
    request.warn('slow', { duration_ms: 1500 });
    expect(lines).toHaveLength(2);
    for (const l of lines) {
      expect(l).not.toContain('\n');
      expect(JSON.parse(l)).toMatchObject({ request_id: 'req-4', service: 'test' });
    }
  });

  it('a field cannot overwrite the reserved keys', () => {
    const { logger, lines } = capture();
    logger.info('real_event', { level: 'debug', service: 'forged', event: 'forged', t: 'forged' });
    expect(JSON.parse(lines[0]!)).toMatchObject({
      level: 'info',
      service: 'test',
      event: 'real_event',
    });
    expect((JSON.parse(lines[0]!) as { t: string }).t).not.toBe('forged');
  });

  it('respects the level and survives circular references', () => {
    const lines: string[] = [];
    const logger = createLogger({ service: 'test', level: 'warn', sink: (l) => lines.push(l) });
    logger.info('dropped');
    const a: Record<string, unknown> = { name: 'loop' };
    a.self = a;
    logger.warn('kept', { a });
    expect(lines).toHaveLength(1);
    expect(redactValue(a)).toBeTruthy();
  });
});
