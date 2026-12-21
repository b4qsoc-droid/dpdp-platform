/**
 * Where a scan verdict is recorded. D3 (Data Governance) owns the evidence lifecycle and its
 * `recordScanResult(db, ctx, storage, fileObjectId, result, now)`: CLEAN moves the object from the quarantine
 * bucket to the evidence bucket, INFECTED deletes it, ERROR leaves it for a retry; each writes a
 * `file.scanned` audit row. The files queue talks to it only through this interface, and main.ts plugs in
 * `governanceScanRecorder`.
 *
 * `recordScanResult` refuses a file that already has a final verdict (`invalid_state`). The job skips such
 * files before it gets here (`already_final`), so the refusal only fires when two jobs race for one file:
 * the loser fails, is retried, and then finds the final verdict and skips.
 */
import { recordScanResult } from '@dpdp/governance';
import type { TenantContext, TenantDb } from '@dpdp/database';
import type { ObjectStorage } from '@dpdp/storage';
import type { ScanVerdict } from './scanner.js';

export interface ScanResultRecorder {
  record(
    db: TenantDb,
    ctx: TenantContext,
    storage: ObjectStorage,
    fileObjectId: string,
    verdict: ScanVerdict,
    now: Date,
  ): Promise<void>;
}

export const governanceScanRecorder: ScanResultRecorder = {
  record: (db, ctx, storage, fileObjectId, verdict, now) =>
    recordScanResult(db, ctx, storage, fileObjectId, verdict, now),
};
