import { resolveTxt } from 'node:dns/promises';
import { safeEqual, sha256Hex } from '@dpdp/crypto';

export type VerificationMethod = 'DNS_TXT' | 'HTTP_FILE';

export const DNS_RECORD_PREFIX = '_dpdp-verify';
export const DNS_VALUE_PREFIX = 'dpdp-verify=';

/** Thrown when the proof cannot be checked at all (resolver down), as opposed to "not found". */
export class VerificationUnavailableError extends Error {}
/** Thrown for a method this build does not implement. The route returns 501. */
export class MethodNotImplementedError extends Error {}

export interface DomainVerifier {
  /** True when the domain publishes proof whose SHA-256 equals `tokenHash`. */
  check(input: {
    hostname: string;
    method: VerificationMethod;
    tokenHash: string;
  }): Promise<boolean>;
}

type TxtResolver = (name: string) => Promise<string[][]>;

/**
 * DNS TXT proof: `_dpdp-verify.<hostname>  TXT  "dpdp-verify=<token>"`.
 * HTTP_FILE is deliberately not implemented: a server-side fetch of a client URL needs an SSRF-safe
 * client (resolve, refuse private/loopback/link-local, pin the address) that has not been built.
 */
export class DnsTxtDomainVerifier implements DomainVerifier {
  constructor(private readonly resolve: TxtResolver = resolveTxt) {}

  async check({ hostname, method, tokenHash }: Parameters<DomainVerifier['check']>[0]) {
    if (method !== 'DNS_TXT') {
      throw new MethodNotImplementedError(`${method} verification is not implemented`);
    }
    let records: string[][];
    try {
      records = await this.resolve(`${DNS_RECORD_PREFIX}.${hostname}`);
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === 'ENOTFOUND' || code === 'ENODATA') return false;
      throw new VerificationUnavailableError('DNS lookup failed');
    }
    return records.some((chunks) => {
      const value = chunks.join('');
      return (
        value.startsWith(DNS_VALUE_PREFIX) &&
        safeEqual(sha256Hex(value.slice(DNS_VALUE_PREFIX.length)), tokenHash)
      );
    });
  }
}
