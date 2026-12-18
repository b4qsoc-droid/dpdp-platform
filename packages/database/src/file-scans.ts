import { getClient } from './clients.js';

export interface PendingFileScan {
  tenantId: string;
  fileObjectId: string;
}

/**
 * Uploads that still need a malware scan, across tenants (ids only): scan_status PENDING, or ERROR for
 * more than 10 minutes, created in the last 3 days, not a generated report, tenant not closed.
 * Backed by the SECURITY DEFINER function app_pending_file_scans(); the worker then reads each file
 * inside its own tenant transaction.
 */
export async function listPendingFileScans(now: Date, limit: number): Promise<PendingFileScan[]> {
  const rows = await getClient('app').$queryRaw<{ tenant_id: string; file_object_id: string }[]>`
    SELECT * FROM app_pending_file_scans(${now.toISOString()}::timestamp, ${limit}::integer)`;
  return rows.map((r) => ({ tenantId: r.tenant_id, fileObjectId: r.file_object_id }));
}
