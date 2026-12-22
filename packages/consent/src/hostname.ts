import { isIP } from 'node:net';

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export class HostnameError extends Error {}

/**
 * Lower-cases and validates a bare host name: no scheme, port, path, query, credentials or
 * whitespace. IP literals and localhost are refused for PRODUCTION applications.
 * (IPv6 literals always fail: they need a colon, which is how a port is written.)
 */
export function normaliseHostname(input: string, environment: string): string {
  const host = input.trim().toLowerCase().replace(/\.$/, '');
  if (host.length === 0 || host.length > 253) throw new HostnameError('hostname length is invalid');
  if (/[\s/\\?#@:]/.test(host)) {
    throw new HostnameError('hostname must not include a scheme, port, path or credentials');
  }
  const labels = host.split('.');
  if (!labels.every((l) => LABEL.test(l))) throw new HostnameError('hostname is not valid');
  if (environment === 'PRODUCTION') {
    if (isIP(host) !== 0) throw new HostnameError('IP addresses are not allowed in production');
    if (host === 'localhost' || host.endsWith('.localhost')) {
      throw new HostnameError('localhost is not allowed in production');
    }
  }
  return host;
}
