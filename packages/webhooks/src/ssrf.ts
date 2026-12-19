/**
 * SSRF guard for webhook URLs. It runs when an endpoint is created and again, with a fresh DNS
 * lookup, before every delivery (a name can resolve to a public address at creation and to a private
 * one later: DNS rebinding). The delivery connects to the address that passed the check, never to a
 * second lookup of the name.
 */
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

export type SsrfCode = 'invalid_url' | 'not_https' | 'blocked_address' | 'unresolvable';

export class SsrfError extends Error {
  constructor(readonly code: SsrfCode) {
    super(code);
    this.name = 'SsrfError';
  }
}

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}
export type Resolver = (hostname: string) => Promise<ResolvedAddress[]>;

export const dnsResolver: Resolver = async (hostname) => {
  const rows = await lookup(hostname, { all: true, verbatim: true });
  return rows.map((r) => ({ address: r.address, family: r.family === 6 ? 6 : 4 }));
};

const BLOCKED = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], // "this" network
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, including the 169.254.169.254 metadata address
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // documentation
  ['192.88.99.0', 24], // 6to4 relay
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved and broadcast
] as const) {
  BLOCKED.addSubnet(net, bits, 'ipv4');
}
for (const [net, bits] of [
  ['::', 96], // unspecified, loopback and deprecated IPv4-compatible (::127.0.0.1)
  ['64:ff9b::', 96], // NAT64: embeds an IPv4 address
  ['64:ff9b:1::', 48], // local-use NAT64
  ['100::', 64], // discard
  ['2001::', 23], // IETF protocol assignments, Teredo
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4: embeds an IPv4 address
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['ff00::', 8], // multicast
] as const) {
  BLOCKED.addSubnet(net, bits, 'ipv6');
}

/** True for any address a webhook must never be sent to. IPv4-mapped IPv6 is checked as IPv4. */
export function isBlockedAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return true;
  return BLOCKED.check(address, family === 6 ? 'ipv6' : 'ipv4');
}

export interface VettedTarget {
  url: URL;
  /** The address that passed the check. Connect to this one. */
  address: ResolvedAddress;
}

/**
 * HTTPS only, no credentials in the URL, and every address the host resolves to must be public.
 * One blocked address among several refuses the whole host.
 */
export async function vetWebhookUrl(
  raw: string,
  resolver: Resolver = dnsResolver,
): Promise<VettedTarget> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new SsrfError('invalid_url');
  }
  if (url.protocol !== 'https:') throw new SsrfError('not_https');
  if (url.username || url.password || !url.hostname || raw.length > 2048) {
    throw new SsrfError('invalid_url');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  // Never depends on what DNS says about the loopback names.
  if (host === 'localhost' || host.endsWith('.localhost')) throw new SsrfError('blocked_address');
  let addresses: ResolvedAddress[];
  if (isIP(host)) {
    addresses = [{ address: host, family: isIP(host) === 6 ? 6 : 4 }];
  } else {
    try {
      addresses = await resolver(host);
    } catch {
      throw new SsrfError('unresolvable');
    }
  }
  if (addresses.length === 0) throw new SsrfError('unresolvable');
  if (addresses.some((a) => isBlockedAddress(a.address))) throw new SsrfError('blocked_address');
  return { url, address: addresses[0]! };
}
