import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  EnvelopeCipher,
  EnvelopeError,
  KeyConfigError,
  KmsKeyProvider,
  LocalKeyProvider,
  envelopeKeyId,
  type KmsClient,
} from '../src/index.js';

const k1 = randomBytes(32);
const k2 = randomBytes(32);
const ctx = '0190d1c0-0000-7000-8000-000000000001:privacy_requests.requester_email_enc';
const plaintext = 'synthetic.person@example.invalid';

function providerV1(): LocalKeyProvider {
  return new LocalKeyProvider(new Map([['local-v1', k1]]), 'local-v1');
}
function providerV1V2(active: 'local-v1' | 'local-v2'): LocalKeyProvider {
  return new LocalKeyProvider(
    new Map([
      ['local-v1', k1],
      ['local-v2', k2],
    ]),
    active,
  );
}

/** Offsets inside a v1 envelope (see envelope.ts). */
function layout(env: Buffer) {
  const keyIdLen = env[2]!;
  const wrappedLenOffset = 3 + keyIdLen;
  const wrappedLen = env.readUInt16BE(wrappedLenOffset);
  const wrappedStart = wrappedLenOffset + 2;
  const ivStart = wrappedStart + wrappedLen;
  const tagStart = ivStart + 12;
  const ctStart = tagStart + 16;
  return { keyIdStart: 3, wrappedStart, ivStart, tagStart, ctStart };
}

function flip(env: Buffer, index: number): Buffer {
  const copy = Buffer.from(env);
  copy[index] = copy[index]! ^ 0x01;
  return copy;
}

describe('EnvelopeCipher: encrypt/decrypt', () => {
  it('round-trips and records the key id in the envelope', async () => {
    const cipher = new EnvelopeCipher(providerV1());
    const env = await cipher.encrypt(plaintext, ctx);
    expect(envelopeKeyId(env)).toBe('local-v1');
    expect(env.includes(Buffer.from(plaintext))).toBe(false);
    expect(await cipher.decryptToString(env, ctx)).toBe(plaintext);
  });

  it('uses a fresh data key and IV per record (same input -> different envelopes)', async () => {
    const cipher = new EnvelopeCipher(providerV1());
    const a = await cipher.encrypt(plaintext, ctx);
    const b = await cipher.encrypt(plaintext, ctx);
    expect(a.equals(b)).toBe(false);
    const la = layout(a);
    const lb = layout(b);
    expect(
      a.subarray(la.wrappedStart, la.ivStart).equals(b.subarray(lb.wrappedStart, lb.ivStart)),
    ).toBe(false);
  });

  it('round-trips binary and empty plaintext', async () => {
    const cipher = new EnvelopeCipher(providerV1());
    const bin = randomBytes(1024);
    expect((await cipher.decrypt(await cipher.encrypt(bin, ctx), ctx)).equals(bin)).toBe(true);
    expect(await cipher.decryptToString(await cipher.encrypt('', ctx), ctx)).toBe('');
  });

  it('rejects a missing context', async () => {
    const cipher = new EnvelopeCipher(providerV1());
    await expect(cipher.encrypt(plaintext, '')).rejects.toBeInstanceOf(EnvelopeError);
  });
});

describe('EnvelopeCipher: tampering and misuse are detected', () => {
  it('fails with a different context (ciphertext moved to another tenant/column)', async () => {
    const cipher = new EnvelopeCipher(providerV1());
    const env = await cipher.encrypt(plaintext, ctx);
    await expect(cipher.decrypt(env, ctx.replace('0001:', '0002:'))).rejects.toBeInstanceOf(
      EnvelopeError,
    );
  });

  it.each(['ciphertext', 'tag', 'iv', 'wrapped key'] as const)(
    'fails when the %s is modified',
    async (part) => {
      const cipher = new EnvelopeCipher(providerV1());
      const env = await cipher.encrypt(plaintext, ctx);
      const l = layout(env);
      const index = {
        ciphertext: l.ctStart,
        tag: l.tagStart,
        iv: l.ivStart,
        'wrapped key': l.wrappedStart + 20,
      }[part];
      await expect(cipher.decrypt(flip(env, index), ctx)).rejects.toBeInstanceOf(EnvelopeError);
    },
  );

  it('fails when the key id is swapped to another configured key', async () => {
    const provider = providerV1V2('local-v1');
    const cipher = new EnvelopeCipher(provider);
    const env = await cipher.encrypt(plaintext, ctx);
    const forged = Buffer.from(env);
    forged.write('local-v2', 3, 'utf8');
    await expect(cipher.decrypt(forged, ctx)).rejects.toBeInstanceOf(EnvelopeError);
  });

  it('fails on truncated, foreign or unknown-version input', async () => {
    const cipher = new EnvelopeCipher(providerV1());
    const env = await cipher.encrypt(plaintext, ctx);
    await expect(cipher.decrypt(env.subarray(0, env.length - 40), ctx)).rejects.toBeInstanceOf(
      EnvelopeError,
    );
    await expect(cipher.decrypt(Buffer.from('not an envelope'), ctx)).rejects.toBeInstanceOf(
      EnvelopeError,
    );
    const v2 = Buffer.from(env);
    v2[1] = 0x02;
    await expect(cipher.decrypt(v2, ctx)).rejects.toThrow(/Unsupported envelope version/);
  });

  it('fails with an unknown master key', async () => {
    const env = await new EnvelopeCipher(providerV1V2('local-v2')).encrypt(plaintext, ctx);
    await expect(new EnvelopeCipher(providerV1()).decrypt(env, ctx)).rejects.toThrow(/local-v2/);
  });
});

describe('Key rotation', () => {
  it('re-wraps under the new active key; old master key can then be retired', async () => {
    const before = await new EnvelopeCipher(providerV1()).encrypt(plaintext, ctx);
    const rotating = new EnvelopeCipher(providerV1V2('local-v2'));
    expect(await rotating.decryptToString(before, ctx)).toBe(plaintext); // old rows still readable

    const after = await rotating.rewrap(before);
    expect(envelopeKeyId(after)).toBe('local-v2');
    // Ciphertext body, IV and tag are unchanged: only the data key wrapping changed.
    expect(
      after.subarray(layout(after).ivStart).equals(before.subarray(layout(before).ivStart)),
    ).toBe(true);

    const v2Only = new EnvelopeCipher(
      new LocalKeyProvider(new Map([['local-v2', k2]]), 'local-v2'),
    );
    expect(await v2Only.decryptToString(after, ctx)).toBe(plaintext);
    await expect(v2Only.decrypt(before, ctx)).rejects.toBeInstanceOf(EnvelopeError);
  });

  it('is a no-op for envelopes already on the active key', async () => {
    const cipher = new EnvelopeCipher(providerV1());
    const env = await cipher.encrypt(plaintext, ctx);
    expect((await cipher.rewrap(env)).equals(env)).toBe(true);
  });
});

describe('LocalKeyProvider.fromEnv', () => {
  const b64 = (b: Buffer) => b.toString('base64');

  it('loads every versioned key and selects the active one', () => {
    const p = LocalKeyProvider.fromEnv({
      ENCRYPTION_MASTER_KEY_V1: b64(k1),
      ENCRYPTION_MASTER_KEY_V2: b64(k2),
      ENCRYPTION_ACTIVE_KEY_VERSION: '2',
    });
    expect(p.activeKeyId).toBe('local-v2');
  });

  it('rejects short keys, a missing active key and production use', () => {
    expect(() =>
      LocalKeyProvider.fromEnv({
        ENCRYPTION_MASTER_KEY_V1: b64(randomBytes(16)),
        ENCRYPTION_ACTIVE_KEY_VERSION: '1',
      }),
    ).toThrow(KeyConfigError);
    expect(() =>
      LocalKeyProvider.fromEnv({
        ENCRYPTION_MASTER_KEY_V1: b64(k1),
        ENCRYPTION_ACTIVE_KEY_VERSION: '3',
      }),
    ).toThrow(/local-v3/);
    expect(() =>
      LocalKeyProvider.fromEnv({
        NODE_ENV: 'production',
        ENCRYPTION_MASTER_KEY_V1: b64(k1),
        ENCRYPTION_ACTIVE_KEY_VERSION: '1',
      }),
    ).toThrow(/production/);
  });
});

describe('KmsKeyProvider', () => {
  /** Test double standing in for a cloud KMS: holds the key material, binds the context. */
  class FakeKms implements KmsClient {
    readonly keys = new Map([['kms-key-a', randomBytes(32)]]);
    calls = 0;
    async encrypt({
      keyId,
      plaintext,
      context,
    }: {
      keyId: string;
      plaintext: Buffer;
      context: Record<string, string>;
    }) {
      this.calls += 1;
      const iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm', this.keys.get(keyId)!, iv);
      c.setAAD(Buffer.from(JSON.stringify(context)));
      const body = Buffer.concat([c.update(plaintext), c.final()]);
      return Buffer.concat([iv, c.getAuthTag(), body]);
    }
    async decrypt({
      keyId,
      ciphertext,
      context,
    }: {
      keyId: string;
      ciphertext: Buffer;
      context: Record<string, string>;
    }) {
      this.calls += 1;
      const d = createDecipheriv('aes-256-gcm', this.keys.get(keyId)!, ciphertext.subarray(0, 12));
      d.setAAD(Buffer.from(JSON.stringify(context)));
      d.setAuthTag(ciphertext.subarray(12, 28));
      return Buffer.concat([d.update(ciphertext.subarray(28)), d.final()]);
    }
  }

  it('wraps and unwraps data keys through the KMS client', async () => {
    const kms = new FakeKms();
    const cipher = new EnvelopeCipher(new KmsKeyProvider(kms, 'kms-key-a'));
    const env = await cipher.encrypt(plaintext, ctx);
    expect(envelopeKeyId(env)).toBe('kms-key-a');
    expect(await cipher.decryptToString(env, ctx)).toBe(plaintext);
    expect(kms.calls).toBe(2);
  });

  it('surfaces KMS unwrap failures as EnvelopeError', async () => {
    const kms = new FakeKms();
    const cipher = new EnvelopeCipher(new KmsKeyProvider(kms, 'kms-key-a'));
    const env = await cipher.encrypt(plaintext, ctx);
    await expect(
      cipher.decrypt(flip(env, layout(env).wrappedStart + 5), ctx),
    ).rejects.toBeInstanceOf(EnvelopeError);
  });
});
