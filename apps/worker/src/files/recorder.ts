/**
 * Where a scan verdict is recorded. D3 (Data Governance) owns the evidence lifecycle and its
 * `recordScanResult(db, ctx, storage, fileObjectId, result)`: CLEAN moves the object from the quarantine
 * bucket to the evidence bucket, INFECTED deletes it, ERROR leaves it for a retry; each writes a
 * `file.scanned` audit row. The files queue talks to it only through this interface.
 *
 * WIRING (D3's package is not on this branch yet): `createInterimScanRecorder()` below does exactly what
 * D3 documents, so the pipeline works end to end today. When @dpdp/governance is merged, replace it with
 *
 *     const recorder: ScanResultRecorder = {
 *       record: (db, ctx, storage, id, verdict, now) => recordScanResult(db, ctx, storage, id, verdict, now),
 *     };
 *
 * in main.ts and delete the interim implementation. Nothing else changes.
 */
import { writeAuditEvent, type TenantContext, type TenantDb } from '@dpdp/database';
import type { ObjectStorage } from '@dpdp/storage';
import { PermanentJobError } from '../errors.js';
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

export function createInterimScanRecorder(): ScanResultRecorder {
  return {
    async record(db, ctx, storage, fileObjectId, verdict, now) {
      const file = await db.fileObject.findFirst({
        where: { id: fileObjectId, tenantId: ctx.tenantId },
      });
      if (!file) throw new PermanentJobError('not_found');
      // A final verdict is never overwritten (a repeated job is a no-op).
      if (file.scanStatus === 'CLEAN' || file.scanStatus === 'INFECTED') return;
      const quarantine = { bucket: file.bucket, key: file.objectKey };
      if (verdict === 'CLEAN') {
        if (!(await storage.head(quarantine))) throw new PermanentJobError('file_not_ready');
        const target = { bucket: storage.buckets.evidence, key: file.objectKey };
        await storage.copy(quarantine, target);
        await storage.delete(quarantine);
        await db.fileObject.update({
          where: { tenantId_id: { tenantId: ctx.tenantId, id: file.id } },
          data: { bucket: target.bucket, scanStatus: 'CLEAN', scannedAt: now },
        });
      } else {
        if (verdict === 'INFECTED') await storage.delete(quarantine);
        await db.fileObject.update({
          where: { tenantId_id: { tenantId: ctx.tenantId, id: file.id } },
          data: { scanStatus: verdict, scannedAt: now },
        });
      }
      await writeAuditEvent(db, ctx, {
        action: 'file.scanned',
        targetType: 'file_object',
        targetId: file.id,
        metadata: { scan_status: verdict },
      });
    },
  };
}
