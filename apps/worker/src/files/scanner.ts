/**
 * Malware scanner port. Production uses ClamAV (clamav.ts, docker compose profile `scan`).
 * FakeScanner exists only for tests.
 */
import type { Readable } from 'node:stream';

export type ScanVerdict = 'CLEAN' | 'INFECTED' | 'ERROR';

export interface FileScanner {
  /**
   * Scans the stream. `INFECTED` and `CLEAN` are verdicts about the content; `ERROR` is a scanner that
   * answered but could not decide (for example the file is over its size limit). A scanner that cannot be
   * reached at all must THROW (JobError `scanner_unavailable`), so the file keeps its status and the job
   * is retried instead of the file being marked ERROR.
   */
  scan(stream: Readable, sizeBytes: number): Promise<ScanVerdict>;
}

export const FAKE_INFECTED_MARKER = 'FAKE-SCANNER-INFECTED';
export const FAKE_ERROR_MARKER = 'FAKE-SCANNER-ERROR';

/**
 * A FAKE, NOT A MALWARE SCANNER. It reads the stream and answers INFECTED if the bytes contain
 * `FAKE-SCANNER-INFECTED`, ERROR if they contain `FAKE-SCANNER-ERROR`, otherwise CLEAN. It detects nothing
 * real. Real ClamAV is required before any live data: see docs/M34-REPORTS-SCAN.md.
 */
export class FakeScanner implements FileScanner {
  readonly scanned: number[] = [];
  unavailable = false;

  async scan(stream: Readable, sizeBytes: number): Promise<ScanVerdict> {
    if (this.unavailable) {
      const { JobError } = await import('../errors.js');
      throw new JobError('scanner_unavailable');
    }
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk as Buffer));
    this.scanned.push(sizeBytes);
    const text = Buffer.concat(chunks).toString('latin1');
    if (text.includes(FAKE_INFECTED_MARKER)) return 'INFECTED';
    if (text.includes(FAKE_ERROR_MARKER)) return 'ERROR';
    return 'CLEAN';
  }
}
