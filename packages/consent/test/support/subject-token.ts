/**
 * What a client's OWN BACKEND does before a browser withdrawal: sign a short-lived subject token with the
 * per-application subject-signing secret (docs/integration/subject-token.md). Used by the consent tests, the
 * release gates and the synthetic test site's backend endpoint. It is deliberately independent of the
 * server's verifier (plain node:crypto) and is NOT part of the browser SDK, which must never hold a secret.
 */
import { createHmac, randomBytes } from 'node:crypto';

export interface SubjectTokenInput {
  /** The 64-hex secret shown once at creation. */
  secret: string;
  kid: string;
  tenantId: string;
  applicationId: string;
  /** The subject reference as the client knows it. */
  subject: string;
  /** The clock of the signer, milliseconds (default now). */
  nowMs?: number;
  /** Seconds between iat and exp (default 300). */
  lifetimeSeconds?: number;
  /** Overrides, to build a bad token on purpose. */
  claims?: Partial<{
    tid: string;
    aid: string;
    sub: string;
    iat: number;
    exp: number;
    jti: string;
  }>;
  header?: Record<string, unknown>;
}

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');

export function signSubjectToken(i: SubjectTokenInput): string {
  const iat = Math.floor((i.nowMs ?? Date.now()) / 1000);
  const header = b64({ alg: 'HS256', kid: i.kid, ...i.header });
  const claims = b64({
    tid: i.tenantId,
    aid: i.applicationId,
    sub: i.subject,
    iat,
    exp: iat + (i.lifetimeSeconds ?? 300),
    jti: randomBytes(16).toString('base64url'),
    ...i.claims,
  });
  const signature = createHmac('sha256', i.secret)
    .update(`${header}.${claims}`)
    .digest('base64url');
  return `${header}.${claims}.${signature}`;
}
