/**
 * The ClamAV client speaks clamd's INSTREAM protocol. These tests run it against a small TCP server that
 * implements the same framing and answers like clamd does; they prove the framing and the verdict mapping.
 * They do NOT prove that real ClamAV detects malware: that needs the `scan` compose profile (see
 * docs/M34-REPORTS-SCAN.md).
 */
import net from 'node:net';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { ClamAvScanner, parseClamdReply } from '../src/files/clamav.js';

interface Seen {
  command: string;
  chunks: Buffer[];
  terminated: boolean;
}

/** A clamd stand-in: reads zINSTREAM + length-prefixed chunks + a zero length, then answers. */
function fakeClamd(answer: (body: Buffer) => string | null) {
  const seen: Seen[] = [];
  const server = net.createServer((socket) => {
    let buf = Buffer.alloc(0);
    const record: Seen = { command: '', chunks: [], terminated: false };
    seen.push(record);
    socket.on('error', () => undefined);
    socket.on('data', (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      if (!record.command) {
        const nul = buf.indexOf(0);
        if (nul < 0) return;
        record.command = buf.subarray(0, nul).toString();
        buf = buf.subarray(nul + 1);
      }
      for (;;) {
        if (buf.length < 4) return;
        const len = buf.readUInt32BE(0);
        if (len === 0) {
          record.terminated = true;
          const reply = answer(Buffer.concat(record.chunks));
          if (reply !== null) socket.end(`${reply}\0`);
          else socket.destroy();
          return;
        }
        if (buf.length < 4 + len) return;
        record.chunks.push(buf.subarray(4, 4 + len));
        buf = buf.subarray(4 + len);
      }
    });
  });
  return new Promise<{ port: number; seen: Seen[]; close(): Promise<void> }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: (server.address() as net.AddressInfo).port,
        seen,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

let closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(closers.map((c) => c()));
  closers = [];
});
async function start(answer: (body: Buffer) => string | null) {
  const s = await fakeClamd(answer);
  closers.push(s.close);
  return s;
}

describe('parseClamdReply', () => {
  it('maps clamd answers to verdicts', () => {
    expect(parseClamdReply('stream: OK\0')).toBe('CLEAN');
    expect(parseClamdReply('stream: Eicar-Test-Signature FOUND\0')).toBe('INFECTED');
    expect(parseClamdReply('INSTREAM size limit exceeded. ERROR\0')).toBe('ERROR');
    expect(parseClamdReply('')).toBe('ERROR');
  });
});

describe('ClamAvScanner', () => {
  it('frames the stream (zINSTREAM, length-prefixed chunks of at most 64 KB, zero terminator) and returns CLEAN', async () => {
    const clamd = await start(() => 'stream: OK');
    const body = Buffer.alloc(150_000, 7);
    const scanner = new ClamAvScanner('127.0.0.1', clamd.port, 5000);
    expect(await scanner.scan(Readable.from([body]))).toBe('CLEAN');
    const seen = clamd.seen[0]!;
    expect(seen.command).toBe('zINSTREAM');
    expect(seen.terminated).toBe(true);
    expect(seen.chunks.map((c) => c.length)).toEqual([65_536, 65_536, 18_928]);
    expect(Buffer.concat(seen.chunks).equals(body)).toBe(true);
  });

  it('INFECTED when clamd reports FOUND', async () => {
    const clamd = await start(() => 'stream: Synthetic.Test.Signature FOUND');
    const scanner = new ClamAvScanner('127.0.0.1', clamd.port, 5000);
    expect(await scanner.scan(Readable.from([Buffer.from('anything')]))).toBe('INFECTED');
  });

  it('ERROR when clamd answers with an error (for example the size limit)', async () => {
    const clamd = await start(() => 'INSTREAM size limit exceeded. ERROR');
    const scanner = new ClamAvScanner('127.0.0.1', clamd.port, 5000);
    expect(await scanner.scan(Readable.from([Buffer.from('x')]))).toBe('ERROR');
  });

  it('an empty file is still a valid stream', async () => {
    const clamd = await start((b) => (b.length === 0 ? 'stream: OK' : 'stream: X FOUND'));
    const scanner = new ClamAvScanner('127.0.0.1', clamd.port, 5000);
    expect(await scanner.scan(Readable.from([]))).toBe('CLEAN');
  });

  it('throws scanner_unavailable when nothing listens, or the daemon hangs up without an answer', async () => {
    const dead = net.createServer();
    await new Promise<void>((r) => dead.listen(0, '127.0.0.1', r));
    const port = (dead.address() as net.AddressInfo).port;
    await new Promise<void>((r) => dead.close(() => r()));
    await expect(
      new ClamAvScanner('127.0.0.1', port, 2000).scan(Readable.from([Buffer.from('x')])),
    ).rejects.toMatchObject({ code: 'scanner_unavailable' });

    const hangup = await start(() => null);
    await expect(
      new ClamAvScanner('127.0.0.1', hangup.port, 2000).scan(Readable.from([Buffer.from('x')])),
    ).rejects.toMatchObject({ code: 'scanner_unavailable' });
  });

  it('times out instead of waiting forever', async () => {
    const silent = net.createServer((s) => {
      s.on('error', () => undefined);
      s.resume(); // read (and ignore) so the client's close is noticed
    });
    await new Promise<void>((r) => silent.listen(0, '127.0.0.1', r));
    closers.push(() => new Promise((r) => silent.close(() => r())));
    const port = (silent.address() as net.AddressInfo).port;
    await expect(
      new ClamAvScanner('127.0.0.1', port, 300).scan(Readable.from([Buffer.from('x')])),
    ).rejects.toMatchObject({ code: 'scanner_unavailable' });
  });
});
