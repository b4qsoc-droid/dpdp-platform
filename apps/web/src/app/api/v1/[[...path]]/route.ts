import { handle } from '@/lib/handler';

// Never cached, never statically rendered: every answer depends on cookies and the database.
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
export const OPTIONS = handle;
