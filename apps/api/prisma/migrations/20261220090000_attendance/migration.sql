-- CreateEnum
CREATE TYPE "attendance_mode" AS ENUM ('DAILY', 'SESSION');

-- CreateEnum
CREATE TYPE "attendance_counts" AS ENUM ('PRESENT', 'ABSENT', 'EXCLUDED');

-- CreateEnum
CREATE TYPE "register_status" AS ENUM ('DRAFT', 'SUBMITTED', 'REOPENED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "audit_event_type" ADD VALUE 'ATTENDANCE_CONFIGURATION_CHANGED';
ALTER TYPE "audit_event_type" ADD VALUE 'ATTENDANCE_REGISTER_CREATED';
ALTER TYPE "audit_event_type" ADD VALUE 'ATTENDANCE_MARKED';
ALTER TYPE "audit_event_type" ADD VALUE 'ATTENDANCE_REGISTER_SUBMITTED';
ALTER TYPE "audit_event_type" ADD VALUE 'ATTENDANCE_CORRECTED';
ALTER TYPE "audit_event_type" ADD VALUE 'ATTENDANCE_REGISTER_REOPENED';
ALTER TYPE "audit_event_type" ADD VALUE 'ATTENDANCE_EXPORTED';

-- CreateTable
CREATE TABLE "attendance_settings" (
    "school_id" UUID NOT NULL,
    "mode" "attendance_mode" NOT NULL DEFAULT 'DAILY',
    "updated_by_user_id" UUID,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attendance_settings_pkey" PRIMARY KEY ("school_id")
);

-- CreateTable
CREATE TABLE "attendance_statuses" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "name_key" TEXT NOT NULL,
    "description" TEXT,
    "counts_as" "attendance_counts" NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "attendance_statuses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attendance_sessions" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "name_key" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "attendance_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attendance_closures" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "reason" TEXT NOT NULL,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attendance_closures_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attendance_registers" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "academic_year_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "session_id" UUID,
    "session_name" TEXT,
    "status" "register_status" NOT NULL DEFAULT 'DRAFT',
    "responsible_staff_id" UUID,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "submitted_by_user_id" UUID,
    "submitted_at" TIMESTAMPTZ(3),
    "reopen_count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "attendance_registers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attendance_entries" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "register_id" UUID NOT NULL,
    "academic_year_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "enrollment_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "status_id" UUID,
    "status_name" TEXT,
    "counts_as" "attendance_counts",
    "remark" TEXT,
    "recorded_by_user_id" UUID,
    "recorded_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attendance_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attendance_corrections" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "register_id" UUID NOT NULL,
    "entry_id" UUID NOT NULL,
    "previous_status_name" TEXT,
    "previous_counts_as" "attendance_counts",
    "previous_remark" TEXT,
    "new_status_name" TEXT,
    "new_counts_as" "attendance_counts",
    "new_remark" TEXT,
    "reason" TEXT NOT NULL,
    "corrected_by_user_id" UUID NOT NULL,
    "corrected_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attendance_corrections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attendance_reopenings" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "register_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "reopened_by_user_id" UUID NOT NULL,
    "reopened_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attendance_reopenings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "attendance_statuses_school_id_id_key" ON "attendance_statuses"("school_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_statuses_school_id_name_key_key" ON "attendance_statuses"("school_id", "name_key");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_sessions_school_id_id_key" ON "attendance_sessions"("school_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_sessions_school_id_name_key_key" ON "attendance_sessions"("school_id", "name_key");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_closures_school_id_date_key" ON "attendance_closures"("school_id", "date");

-- CreateIndex
CREATE INDEX "attendance_registers_school_id_date_idx" ON "attendance_registers"("school_id", "date");

-- CreateIndex
CREATE INDEX "attendance_registers_school_id_unit_id_date_idx" ON "attendance_registers"("school_id", "unit_id", "date");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_registers_school_id_id_key" ON "attendance_registers"("school_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_registers_school_id_id_academic_year_id_unit_id_key" ON "attendance_registers"("school_id", "id", "academic_year_id", "unit_id");

-- CreateIndex
CREATE INDEX "attendance_entries_school_id_student_id_idx" ON "attendance_entries"("school_id", "student_id");

-- CreateIndex
CREATE INDEX "attendance_entries_school_id_enrollment_id_idx" ON "attendance_entries"("school_id", "enrollment_id");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_entries_school_id_id_key" ON "attendance_entries"("school_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_entries_school_id_id_register_id_key" ON "attendance_entries"("school_id", "id", "register_id");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_entries_register_id_enrollment_id_key" ON "attendance_entries"("register_id", "enrollment_id");

-- CreateIndex
CREATE INDEX "attendance_corrections_school_id_register_id_idx" ON "attendance_corrections"("school_id", "register_id");

-- CreateIndex
CREATE INDEX "attendance_corrections_school_id_entry_id_idx" ON "attendance_corrections"("school_id", "entry_id");

-- CreateIndex
CREATE INDEX "attendance_reopenings_school_id_register_id_idx" ON "attendance_reopenings"("school_id", "register_id");

-- AddForeignKey
ALTER TABLE "attendance_settings" ADD CONSTRAINT "attendance_settings_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_statuses" ADD CONSTRAINT "attendance_statuses_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_sessions" ADD CONSTRAINT "attendance_sessions_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_closures" ADD CONSTRAINT "attendance_closures_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_registers" ADD CONSTRAINT "attendance_registers_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_registers" ADD CONSTRAINT "attendance_registers_school_id_academic_year_id_fkey" FOREIGN KEY ("school_id", "academic_year_id") REFERENCES "academic_years"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_registers" ADD CONSTRAINT "attendance_registers_school_id_unit_id_fkey" FOREIGN KEY ("school_id", "unit_id") REFERENCES "structure_units"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_registers" ADD CONSTRAINT "attendance_registers_school_id_session_id_fkey" FOREIGN KEY ("school_id", "session_id") REFERENCES "attendance_sessions"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_registers" ADD CONSTRAINT "attendance_registers_school_id_responsible_staff_id_fkey" FOREIGN KEY ("school_id", "responsible_staff_id") REFERENCES "staff"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_entries" ADD CONSTRAINT "attendance_entries_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_entries" ADD CONSTRAINT "attendance_entries_school_id_register_id_academic_year_id__fkey" FOREIGN KEY ("school_id", "register_id", "academic_year_id", "unit_id") REFERENCES "attendance_registers"("school_id", "id", "academic_year_id", "unit_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_entries" ADD CONSTRAINT "attendance_entries_school_id_enrollment_id_student_id_acad_fkey" FOREIGN KEY ("school_id", "enrollment_id", "student_id", "academic_year_id") REFERENCES "enrollments"("school_id", "id", "student_id", "academic_year_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_entries" ADD CONSTRAINT "attendance_entries_school_id_status_id_fkey" FOREIGN KEY ("school_id", "status_id") REFERENCES "attendance_statuses"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_corrections" ADD CONSTRAINT "attendance_corrections_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_corrections" ADD CONSTRAINT "attendance_corrections_school_id_register_id_fkey" FOREIGN KEY ("school_id", "register_id") REFERENCES "attendance_registers"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_corrections" ADD CONSTRAINT "attendance_corrections_school_id_entry_id_register_id_fkey" FOREIGN KEY ("school_id", "entry_id", "register_id") REFERENCES "attendance_entries"("school_id", "id", "register_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_reopenings" ADD CONSTRAINT "attendance_reopenings_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_reopenings" ADD CONSTRAINT "attendance_reopenings_school_id_register_id_fkey" FOREIGN KEY ("school_id", "register_id") REFERENCES "attendance_registers"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- Attendance rules the schema cannot say on its own.
-- ---------------------------------------------------------------------------

ALTER TABLE "attendance_statuses" ADD CONSTRAINT "attendance_statuses_name_check" CHECK (btrim("name") <> '');
ALTER TABLE "attendance_sessions" ADD CONSTRAINT "attendance_sessions_name_check" CHECK (btrim("name") <> '');
ALTER TABLE "attendance_closures" ADD CONSTRAINT "attendance_closures_reason_check" CHECK (btrim("reason") <> '');

-- One register per class, date and session. A daily register has no session, so null is made comparable.
CREATE UNIQUE INDEX "attendance_registers_context_key"
  ON "attendance_registers" ("school_id", "unit_id", "date", COALESCE("session_id", '00000000-0000-0000-0000-000000000000'::uuid));

ALTER TABLE "attendance_registers"
  ADD CONSTRAINT "attendance_registers_session_check" CHECK (("session_id" IS NULL) = ("session_name" IS NULL)),
  ADD CONSTRAINT "attendance_registers_submission_check" CHECK (
    ("status" = 'DRAFT' AND "submitted_at" IS NULL AND "reopen_count" = 0)
    OR ("status" = 'SUBMITTED' AND "submitted_at" IS NOT NULL AND "submitted_by_user_id" IS NOT NULL)
    OR ("status" = 'REOPENED' AND "submitted_at" IS NOT NULL AND "reopen_count" > 0));

-- A mark is all or nothing: a status with its name and counting rule, who and when; or none of them.
ALTER TABLE "attendance_entries" ADD CONSTRAINT "attendance_entries_mark_check" CHECK (
  ("status_id" IS NULL AND "status_name" IS NULL AND "counts_as" IS NULL AND "recorded_by_user_id" IS NULL AND "recorded_at" IS NULL)
  OR ("status_id" IS NOT NULL AND "status_name" IS NOT NULL AND "counts_as" IS NOT NULL AND "recorded_by_user_id" IS NOT NULL AND "recorded_at" IS NOT NULL));

ALTER TABLE "attendance_corrections" ADD CONSTRAINT "attendance_corrections_reason_check" CHECK (btrim("reason") <> '');
ALTER TABLE "attendance_reopenings" ADD CONSTRAINT "attendance_reopenings_reason_check" CHECK (btrim("reason") <> '');

-- ---------------------------------------------------------------------------
-- Corrections and reopenings are never edited. A submitted register's entries change
-- only together with a correction row written in the same transaction.
-- ---------------------------------------------------------------------------

REVOKE UPDATE, DELETE ON TABLE "attendance_corrections", "attendance_reopenings" FROM smsys_runtime;

CREATE FUNCTION "attendance_record_is_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'attendance history cannot be changed or deleted (%)', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END $$;

CREATE TRIGGER "attendance_corrections_immutable" BEFORE UPDATE OR DELETE ON "attendance_corrections"
  FOR EACH ROW EXECUTE FUNCTION "attendance_record_is_immutable"();
CREATE TRIGGER "attendance_reopenings_immutable" BEFORE UPDATE OR DELETE ON "attendance_reopenings"
  FOR EACH ROW EXECUTE FUNCTION "attendance_record_is_immutable"();

CREATE FUNCTION "attendance_entry_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE register_status "register_status";
BEGIN
  SELECT r."status" INTO register_status FROM "attendance_registers" r WHERE r."id" = OLD."register_id";
  IF register_status = 'SUBMITTED' THEN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'entries of a submitted register cannot be deleted' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW."status_id" IS DISTINCT FROM OLD."status_id" OR NEW."remark" IS DISTINCT FROM OLD."remark" THEN
      IF NOT EXISTS (
        SELECT 1 FROM "attendance_corrections" c
        WHERE c."entry_id" = OLD."id" AND c."corrected_at" = transaction_timestamp()::timestamptz(3)
          AND c."new_status_name" IS NOT DISTINCT FROM NEW."status_name" AND c."new_remark" IS NOT DISTINCT FROM NEW."remark"
      ) THEN
        RAISE EXCEPTION 'a submitted attendance entry changes only through a correction' USING ERRCODE = 'restrict_violation';
      END IF;
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "attendance_entries_guard" BEFORE UPDATE OR DELETE ON "attendance_entries"
  FOR EACH ROW EXECUTE FUNCTION "attendance_entry_guard"();

-- ---------------------------------------------------------------------------
-- Existing schools: settings, the standard statuses, and the permissions for administrators.
-- ---------------------------------------------------------------------------

INSERT INTO "attendance_settings" ("school_id") SELECT "id" FROM "schools" ON CONFLICT DO NOTHING;

INSERT INTO "attendance_statuses" ("id", "school_id", "name", "name_key", "counts_as", "sort_order", "updated_at")
SELECT gen_random_uuid(), s."id", d."name", lower(d."name"), d."counts_as"::"attendance_counts", d."sort_order", CURRENT_TIMESTAMP
FROM "schools" s
CROSS JOIN (VALUES ('Present', 'PRESENT', 1), ('Absent', 'ABSENT', 2), ('Late', 'PRESENT', 3), ('Excused', 'EXCLUDED', 4)) AS d("name", "counts_as", "sort_order")
ON CONFLICT DO NOTHING;

INSERT INTO "school_role_permissions" ("school_id", "school_role_id", "permission")
SELECT role."school_id", role."id", p."permission"
FROM "school_roles" role
CROSS JOIN (VALUES
  ('school.attendance.read'), ('school.attendance.configuration.manage'), ('school.attendance.registers.create'), ('school.attendance.mark'),
  ('school.attendance.submit'), ('school.attendance.correct'), ('school.attendance.reopen'), ('school.attendance.history.read'),
  ('school.attendance.reports.read'), ('school.attendance.export'), ('school.attendance.scope.all')
) AS p("permission")
WHERE role."key" = 'school_admin'
ON CONFLICT DO NOTHING;
