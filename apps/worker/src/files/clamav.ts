/**
 * ClamAV client over clamd's INSTREAM command (TCP). Protocol: send `zINSTREAM\0`, then chunks as a 4-byte
 * big-endian length followed by the bytes, then a zero length. clamd answers `stream: OK`,
 * `stream: <signature> FOUND` or `... ERROR` terminated by NUL. See `man clamd`.
 *
 * Start the daemon locally with: docker compose --profile scan up -d clamav (about 3 GB of RAM; wait until
 * it reports healthy, as it downloads signatures first).
 */
import net from 'node:net';
import type { Readable } from 'node:stream';
import { JobError } from '../errors.js';
import type { FileScanner, ScanVerdict } from './scanner.js';

const CHUNK = 64 * 1024;

export function parseClamdReply(reply: string): ScanVerdict {
  const text = reply.replace(/\0/g, '').trim();
  if (/\bFOUND$/.test(text)) return 'INFECTED';
  if (/\bOK$/.test(text)) return 'CLEAN';
  return 'ERROR';
}

export class ClamAvScanner implements FileScanner {
  constructor(
    private readonly host: string,
    private readonly port: number,
    private readonly timeoutMs: number,
  ) {}

  scan(stream: Readable): Promise<ScanVerdict> {
    return new Promise<ScanVerdict>((resolve, reject) => {
      const socket = net.connect({ host: this.host, port: this.port });
      const reply: Buffer[] = [];
      let settled = false;
      const done = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        stream.destroy();
        fn();
      };
      const unavailable = () => done(() => reject(new JobError('scanner_unavailable')));
      const timer = setTimeout(unavailable, this.timeoutMs);
      timer.unref();

      socket.on('data', (d) => reply.push(Buffer.from(d)));
      // clamd may close early (size limit): its reply, if any, is still read before deciding.
      socket.on('close', () => {
        if (settled) return;
        const text = Buffer.concat(reply).toString('utf8');
        if (text.length === 0) return unavailable();
        done(() => resolve(parseClamdReply(text)));
      });
      socket.on('error', () => {
        if (Buffer.concat(reply).length === 0) unavailable();
      });

      socket.on('connect', () => {
        void (async () => {
          try {
            socket.write('zINSTREAM\0');
            for await (const raw of stream) {
              const buf = Buffer.from(raw as Buffer);
              for (let i = 0; i < buf.length; i += CHUNK) {
                const part = buf.subarray(i, i + CHUNK);
                const header = Buffer.alloc(4);
                header.writeUInt32BE(part.length);
                if (!socket.write(Buffer.concat([header, part]))) {
                  await new Promise<void>((r) => socket.once('drain', r));
                }
              }
            }
            socket.write(Buffer.alloc(4));
          } catch {
            // The socket's close/error handlers decide the outcome.
          }
        })();
      });
    });
  }
}
