-- A hand-off from the privacy portal is idempotent: one parent erasure task per (workspace, source, request).
-- source_request_id is set on the parent task only, so processor child tasks never collide. NULLs are
-- distinct in PostgreSQL, so tasks without a source request (manual, retention review) are unaffected.
ALTER TABLE "deletion_tasks" ADD COLUMN "source_request_id" UUID;

CREATE UNIQUE INDEX "deletion_tasks_tenant_id_source_source_request_id_key" ON "deletion_tasks"("tenant_id", "source", "source_request_id");
