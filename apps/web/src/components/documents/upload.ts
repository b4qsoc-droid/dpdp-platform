import type { Schemas } from '@dpdp/shared-types';
import { send, type ClientResult } from '@/lib/client-api';
import { UPLOAD_MAX_BYTES, UPLOAD_TYPES } from '@/lib/document-labels';

export type UploadProblem = 'file_type' | 'file_size' | 'upload_failed';

/** The UploadSpec for a chosen file, or the reason it cannot be sent. */
export function uploadSpec(file: File): Schemas['UploadSpec'] | UploadProblem {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  const contentType = UPLOAD_TYPES[ext];
  if (!contentType) return 'file_type';
  if (file.size < 1 || file.size > UPLOAD_MAX_BYTES) return 'file_size';
  return { file_name: file.name, content_type: contentType, size_bytes: file.size };
}

/**
 * Sends the bytes to the signed quarantine URL, then tells the API the upload finished. The API
 * checks the stored size and type, and the malware scanner picks the file up from the queue; the
 * file can be approved or downloaded only once its scan is CLEAN.
 */
export async function putAndComplete(
  documentId: string,
  version: number,
  ticket: Schemas['UploadTicket'],
  file: File,
): Promise<ClientResult<Schemas['DocumentVersion']> | UploadProblem> {
  try {
    const put = await fetch(ticket.url, { method: 'PUT', headers: ticket.headers, body: file });
    if (!put.ok) return 'upload_failed';
  } catch {
    return 'upload_failed';
  }
  return send<Schemas['DocumentVersion']>(
    'POST',
    `/api/v1/documents/${documentId}/versions/${version}/upload-complete`,
  );
}
