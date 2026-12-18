/**
 * Against a REAL clamd (docker compose --profile scan up -d clamav; first start downloads signatures and
 * can take a few minutes). Skipped, with the reason, when no daemon answers PING at CLAMAV_HOST:CLAMAV_PORT.
 * The "infected" sample is the industry-standard EICAR antivirus test string: harmless, but every scanner
 * must flag it.
 */
import net from 'node:net';
import { Readable } from 'node:stream';
import { loadRootEnv } from '@dpdp/database/test-support';
import { describe, expect, it } from 'vitest';
import { ClamAvScanner } from '../src/files/clamav.js';

loadRootEnv();
const host = process.env.CLAMAV_HOST ?? 'localhost';
const port = Number(process.env.CLAMAV_PORT ?? process.env.CLAMAV_HOST_PORT ?? 3310);

function ping(): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(3000, () => done(false));
    socket.on('error', () => done(false));
    socket.on('connect', () => socket.write('zPING\0'));
    socket.on('data', (d) => done(d.toString().startsWith('PONG')));
  });
}
const live = await ping();

const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';
const scanner = new ClamAvScanner(host, port, 60_000);
const stream = (text: string) => Readable.from([Buffer.from(text)]);

describe.skipIf(!live)('ClamAV (real clamd)', () => {
  it('answers CLEAN for ordinary content', async () => {
    const text = 'Synthetic, harmless content.\n';
    expect(await scanner.scan(stream(text))).toBe('CLEAN');
  });
  it('answers INFECTED for the EICAR test string', async () => {
    expect(await scanner.scan(stream(EICAR))).toBe('INFECTED');
  });
});
