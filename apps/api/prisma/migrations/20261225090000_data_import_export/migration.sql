-- CreateEnum
CREATE TYPE "import_type" AS ENUM ('STUDENTS', 'GUARDIANS', 'STAFF', 'ENROLLMENTS', 'FEE_CONFIGURATIONS', 'FEE_ASSIGNMENTS', 'FEE_PAYMENTS', 'ATTENDANCE', 'EXAM_SCORES');

-- CreateEnum
CREATE TYPE "import_status" AS ENUM ('UPLOADED', 'MAPPING_REQUIRED', 'VALIDATING', 'READY_FOR_REVIEW', 'VALIDATION_FAILED', 'APPROVED', 'PROCESSING', 'COMPLETED', 'COMPLETED_WITH_ERRORS', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "import_row_status" AS ENUM ('PENDING', 'VALID', 'INVALID', 'DUPLICATE', 'CONFLICT', 'REVIEW');

-- CreateEnum
CREATE TYPE "import_row_result" AS ENUM ('CREATED', 'UPDATED', 'SKIPPED', 'FAILED');

-- CreateEnum
CREATE TYPE "export_status" AS ENUM ('QUEUED', 'PROCESSING', 'READY', 'FAILED', 'EXPIRED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "audit_event_type" ADD VALUE 'IMPORT_UPLOADED';
ALTER TYPE "audit_event_type" ADD VALUE 'IMPORT_MAPPING_CHANGED';
ALTER TYPE "audit_event_type" ADD VALUE 'IMPORT_VALIDATED';
ALTER TYPE "audit_event_type" ADD VALUE 'IMPORT_APPROVED';
ALTER TYPE "audit_event_type" ADD VALUE 'IMPORT_PROCESSED';
ALTER TYPE "audit_event_type" ADD VALUE 'IMPORT_CANCELLED';
ALTER TYPE "audit_event_type" ADD VALUE 'IMPORT_FILE_DOWNLOADED';
ALTER TYPE "audit_event_type" ADD VALUE 'IMPORT_TEMPLATE_CHANGED';
ALTER TYPE "audit_event_type" ADD VALUE 'EXPORT_REQUESTED';
ALTER TYPE "audit_event_type" ADD VALUE 'EXPORT_GENERATED';
ALTER TYPE "audit_event_type" ADD VALUE 'EXPORT_DOWNLOADED';

-- CreateTable
CREATE TABLE "import_jobs" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "type" "import_type" NOT NULL,
    "status" "import_status" NOT NULL DEFAULT 'UPLOADED',
    "file_name" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "encoding" TEXT,
    "size_bytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "storage_key" TEXT NOT NULL,
    "headers" JSONB NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'CREATE_ONLY',
    "options" JSONB NOT NULL DEFAULT '{}',
    "mapping" JSONB NOT NULL DEFAULT '{}',
    "schema_version" INTEGER NOT NULL,
    "summary" JSONB NOT NULL DEFAULT '{}',
    "revision" INTEGER NOT NULL DEFAULT 1,
    "total_rows" INTEGER NOT NULL,
    "processed_rows" INTEGER NOT NULL DEFAULT 0,
    "created_count" INTEGER NOT NULL DEFAULT 0,
    "updated_count" INTEGER NOT NULL DEFAULT 0,
    "skipped_count" INTEGER NOT NULL DEFAULT 0,
    "failed_count" INTEGER NOT NULL DEFAULT 0,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "error_summary" TEXT,
    "uploaded_by_user_id" UUID NOT NULL,
    "uploaded_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approved_by_user_id" UUID,
    "approved_at" TIMESTAMPTZ(3),
    "completed_at" TIMESTAMPTZ(3),
    "purged_at" TIMESTAMPTZ(3),
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "import_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "import_rows" (
    "school_id" UUID NOT NULL,
    "import_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "cells" JSONB NOT NULL,
    "corrections" JSONB,
    "decision" JSONB,
    "status" "import_row_status" NOT NULL DEFAULT 'PENDING',
    "action" TEXT,
    "messages" JSONB NOT NULL DEFAULT '[]',
    "result" "import_row_result",
    "entity_id" UUID,

    CONSTRAINT "import_rows_pkey" PRIMARY KEY ("import_id","number")
);

-- CreateTable
CREATE TABLE "import_events" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "import_id" UUID NOT NULL,
    "from_status" "import_status",
    "to_status" "import_status" NOT NULL,
    "actor_user_id" UUID,
    "note" TEXT,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "import_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "import_mapping_templates" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "type" "import_type" NOT NULL,
    "name" TEXT NOT NULL,
    "name_key" TEXT NOT NULL,
    "mapping" JSONB NOT NULL,
    "schema_version" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "import_mapping_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "export_jobs" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "filters" JSONB NOT NULL DEFAULT '{}',
    "status" "export_status" NOT NULL DEFAULT 'QUEUED',
    "file_name" TEXT,
    "storage_key" TEXT,
    "size_bytes" INTEGER,
    "sha256" TEXT,
    "record_count" INTEGER,
    "error" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "requested_by_user_id" UUID NOT NULL,
    "requested_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ(3),
    "expires_at" TIMESTAMPTZ(3),
    "download_count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "export_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "import_jobs_storage_key_key" ON "import_jobs"("storage_key");

-- CreateIndex
CREATE INDEX "import_jobs_school_id_uploaded_at_idx" ON "import_jobs"("school_id", "uploaded_at");

-- CreateIndex
CREATE INDEX "import_jobs_status_idx" ON "import_jobs"("status");

-- CreateIndex
CREATE UNIQUE INDEX "import_jobs_school_id_id_key" ON "import_jobs"("school_id", "id");

-- CreateIndex
CREATE INDEX "import_rows_import_id_status_idx" ON "import_rows"("import_id", "status");

-- CreateIndex
CREATE INDEX "import_events_import_id_occurred_at_idx" ON "import_events"("import_id", "occurred_at");

-- CreateIndex
CREATE UNIQUE INDEX "import_mapping_templates_school_id_type_name_key_key" ON "import_mapping_templates"("school_id", "type", "name_key");

-- CreateIndex
CREATE UNIQUE INDEX "export_jobs_storage_key_key" ON "export_jobs"("storage_key");

-- CreateIndex
CREATE INDEX "export_jobs_school_id_requested_at_idx" ON "export_jobs"("school_id", "requested_at");

-- CreateIndex
CREATE INDEX "export_jobs_status_idx" ON "export_jobs"("status");

-- CreateIndex
CREATE UNIQUE INDEX "export_jobs_school_id_id_key" ON "export_jobs"("school_id", "id");

-- AddForeignKey
ALTER TABLE "import_jobs" ADD CONSTRAINT "import_jobs_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "import_rows" ADD CONSTRAINT "import_rows_school_id_import_id_fkey" FOREIGN KEY ("school_id", "import_id") REFERENCES "import_jobs"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "import_events" ADD CONSTRAINT "import_events_school_id_import_id_fkey" FOREIGN KEY ("school_id", "import_id") REFERENCES "import_jobs"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "import_mapping_templates" ADD CONSTRAINT "import_mapping_templates_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "export_jobs" ADD CONSTRAINT "export_jobs_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- History is kept: jobs and templates' jobs are never deleted, events never changed.
REVOKE DELETE ON "import_jobs", "import_rows", "export_jobs" FROM "smsys_runtime";
REVOKE UPDATE, DELETE ON "import_events" FROM "smsys_runtime";
CREATE FUNCTION "import_event_is_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'import history cannot be changed or deleted' USING ERRCODE = 'restrict_violation';
END $$;
CREATE TRIGGER "import_events_immutable" BEFORE UPDATE OR DELETE ON "import_events" FOR EACH ROW EXECUTE FUNCTION "import_event_is_immutable"();

-- A finished or cancelled import never runs again.
CREATE FUNCTION "import_job_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."status" IN ('COMPLETED', 'COMPLETED_WITH_ERRORS', 'CANCELLED') AND NEW."status" <> OLD."status" THEN
    RAISE EXCEPTION 'a finished import cannot change state' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "import_jobs_guard" BEFORE UPDATE ON "import_jobs" FOR EACH ROW EXECUTE FUNCTION "import_job_guard"();

INSERT INTO "school_role_permissions" ("school_id", "school_role_id", "permission")
SELECT r."school_id", r."id", p.permission FROM "school_roles" r
CROSS JOIN (VALUES ('school.imports.read'), ('school.imports.manage'), ('school.imports.review'), ('school.imports.approve'),
  ('school.imports.templates.manage'), ('school.exports.manage'), ('school.exports.full'), ('school.exports.download')) AS p(permission)
WHERE r."key" = 'school_admin'
ON CONFLICT DO NOTHING;
