-- CreateEnum
CREATE TYPE "student_status" AS ENUM ('DRAFT', 'ACTIVE', 'INACTIVE', 'GRADUATED', 'WITHDRAWN', 'TRANSFERRED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "person_gender" AS ENUM ('FEMALE', 'MALE', 'OTHER');

-- CreateEnum
CREATE TYPE "guardian_relationship_type" AS ENUM ('PARENT', 'GUARDIAN', 'OTHER');

-- CreateEnum
CREATE TYPE "enrollment_status" AS ENUM ('ACTIVE', 'PROMOTED', 'REPEATED', 'GRADUATED', 'WITHDRAWN', 'TRANSFERRED');

-- CreateEnum
CREATE TYPE "transition_kind" AS ENUM ('ENROLLED', 'PLACEMENT_CHANGED', 'PROMOTED', 'REPEATED', 'GRADUATED', 'WITHDRAWN', 'TRANSFERRED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "audit_event_type" ADD VALUE 'STUDENT_CHANGED';
ALTER TYPE "audit_event_type" ADD VALUE 'STUDENT_GUARDIAN_CHANGED';
ALTER TYPE "audit_event_type" ADD VALUE 'STUDENT_DOCUMENT_CHANGED';
ALTER TYPE "audit_event_type" ADD VALUE 'STUDENT_ENROLLMENT_CHANGED';
ALTER TYPE "audit_event_type" ADD VALUE 'STUDENT_PROGRESSION';

-- CreateTable
CREATE TABLE "people" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "first_name" TEXT NOT NULL,
    "other_names" TEXT,
    "last_name" TEXT NOT NULL,
    "display_name" TEXT,
    "gender" "person_gender",
    "date_of_birth" DATE,
    "nationality" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "alt_phone" TEXT,
    "address_line" TEXT,
    "town" TEXT,
    "region" TEXT,
    "postal_address" TEXT,
    "occupation" TEXT,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "people_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "students" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "person_id" UUID NOT NULL,
    "admission_number" TEXT,
    "admission_key" TEXT,
    "status" "student_status" NOT NULL DEFAULT 'DRAFT',
    "registered_on" DATE,
    "previous_school" TEXT,
    "previous_school_notes" TEXT,
    "transfer_info" TEXT,
    "extra" JSONB NOT NULL DEFAULT '{}',
    "photo_storage_key" TEXT,
    "photo_content_type" TEXT,
    "photo_size_bytes" INTEGER,
    "photo_sha256" TEXT,
    "photo_updated_at" TIMESTAMPTZ(3),
    "archived_at" TIMESTAMPTZ(3),
    "status_before_archive" "student_status",
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "students_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "student_guardians" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "person_id" UUID NOT NULL,
    "relationship_type" "guardian_relationship_type" NOT NULL,
    "relationship_label" TEXT,
    "is_primary_contact" BOOLEAN NOT NULL DEFAULT false,
    "is_emergency_contact" BOOLEAN NOT NULL DEFAULT false,
    "has_financial_responsibility" BOOLEAN NOT NULL DEFAULT false,
    "can_collect_student" BOOLEAN NOT NULL DEFAULT false,
    "has_educational_responsibility" BOOLEAN NOT NULL DEFAULT false,
    "extra" JSONB NOT NULL DEFAULT '{}',
    "started_on" DATE NOT NULL,
    "ended_on" DATE,
    "note" TEXT,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "student_guardians_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "student_documents" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "category" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "file_name" TEXT NOT NULL,
    "content_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "storage_key" TEXT NOT NULL,
    "issued_on" DATE,
    "expires_on" DATE,
    "uploaded_by_user_id" UUID,
    "uploaded_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "removed_at" TIMESTAMPTZ(3),
    "removed_by_user_id" UUID,

    CONSTRAINT "student_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "enrollments" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "academic_year_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "status" "enrollment_status" NOT NULL DEFAULT 'ACTIVE',
    "enrolled_on" DATE NOT NULL,
    "ended_on" DATE,
    "roll_number" TEXT,
    "placement_note" TEXT,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "enrollments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "progression_batches" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "source_year_id" UUID NOT NULL,
    "source_unit_id" UUID,
    "target_year_id" UUID,
    "note" TEXT,
    "student_count" INTEGER NOT NULL,
    "performed_by_user_id" UUID NOT NULL,
    "performed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "progression_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "enrollment_transitions" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "kind" "transition_kind" NOT NULL,
    "from_enrollment_id" UUID,
    "to_enrollment_id" UUID,
    "from_unit_id" UUID,
    "to_unit_id" UUID,
    "batch_id" UUID,
    "note" TEXT,
    "performed_by_user_id" UUID NOT NULL,
    "performed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "enrollment_transitions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "people_school_id_last_name_first_name_idx" ON "people"("school_id", "last_name", "first_name");

-- CreateIndex
CREATE UNIQUE INDEX "people_school_id_id_key" ON "people"("school_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "students_photo_storage_key_key" ON "students"("photo_storage_key");

-- CreateIndex
CREATE INDEX "students_school_id_status_idx" ON "students"("school_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "students_school_id_id_key" ON "students"("school_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "students_school_id_person_id_key" ON "students"("school_id", "person_id");

-- CreateIndex
CREATE UNIQUE INDEX "students_school_id_admission_key_key" ON "students"("school_id", "admission_key");

-- CreateIndex
CREATE INDEX "student_guardians_school_id_student_id_idx" ON "student_guardians"("school_id", "student_id");

-- CreateIndex
CREATE INDEX "student_guardians_school_id_person_id_idx" ON "student_guardians"("school_id", "person_id");

-- CreateIndex
CREATE UNIQUE INDEX "student_guardians_school_id_id_key" ON "student_guardians"("school_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "student_documents_storage_key_key" ON "student_documents"("storage_key");

-- CreateIndex
CREATE INDEX "student_documents_school_id_student_id_idx" ON "student_documents"("school_id", "student_id");

-- CreateIndex
CREATE UNIQUE INDEX "student_documents_school_id_id_key" ON "student_documents"("school_id", "id");

-- CreateIndex
CREATE INDEX "enrollments_school_id_student_id_idx" ON "enrollments"("school_id", "student_id");

-- CreateIndex
CREATE INDEX "enrollments_school_id_academic_year_id_unit_id_idx" ON "enrollments"("school_id", "academic_year_id", "unit_id");

-- CreateIndex
CREATE UNIQUE INDEX "enrollments_school_id_id_key" ON "enrollments"("school_id", "id");

-- CreateIndex
CREATE INDEX "progression_batches_school_id_source_year_id_idx" ON "progression_batches"("school_id", "source_year_id");

-- CreateIndex
CREATE UNIQUE INDEX "progression_batches_school_id_id_key" ON "progression_batches"("school_id", "id");

-- CreateIndex
CREATE INDEX "enrollment_transitions_school_id_student_id_performed_at_idx" ON "enrollment_transitions"("school_id", "student_id", "performed_at");

-- CreateIndex
CREATE INDEX "enrollment_transitions_school_id_batch_id_idx" ON "enrollment_transitions"("school_id", "batch_id");

-- AddForeignKey
ALTER TABLE "people" ADD CONSTRAINT "people_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "students" ADD CONSTRAINT "students_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "students" ADD CONSTRAINT "students_school_id_person_id_fkey" FOREIGN KEY ("school_id", "person_id") REFERENCES "people"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_guardians" ADD CONSTRAINT "student_guardians_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_guardians" ADD CONSTRAINT "student_guardians_school_id_student_id_fkey" FOREIGN KEY ("school_id", "student_id") REFERENCES "students"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_guardians" ADD CONSTRAINT "student_guardians_school_id_person_id_fkey" FOREIGN KEY ("school_id", "person_id") REFERENCES "people"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_documents" ADD CONSTRAINT "student_documents_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_documents" ADD CONSTRAINT "student_documents_school_id_student_id_fkey" FOREIGN KEY ("school_id", "student_id") REFERENCES "students"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enrollments" ADD CONSTRAINT "enrollments_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enrollments" ADD CONSTRAINT "enrollments_school_id_student_id_fkey" FOREIGN KEY ("school_id", "student_id") REFERENCES "students"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enrollments" ADD CONSTRAINT "enrollments_school_id_academic_year_id_fkey" FOREIGN KEY ("school_id", "academic_year_id") REFERENCES "academic_years"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enrollments" ADD CONSTRAINT "enrollments_school_id_unit_id_fkey" FOREIGN KEY ("school_id", "unit_id") REFERENCES "structure_units"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "progression_batches" ADD CONSTRAINT "progression_batches_performed_by_user_id_fkey" FOREIGN KEY ("performed_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "progression_batches" ADD CONSTRAINT "progression_batches_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "progression_batches" ADD CONSTRAINT "progression_batches_school_id_source_year_id_fkey" FOREIGN KEY ("school_id", "source_year_id") REFERENCES "academic_years"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "progression_batches" ADD CONSTRAINT "progression_batches_school_id_source_unit_id_fkey" FOREIGN KEY ("school_id", "source_unit_id") REFERENCES "structure_units"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "progression_batches" ADD CONSTRAINT "progression_batches_school_id_target_year_id_fkey" FOREIGN KEY ("school_id", "target_year_id") REFERENCES "academic_years"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enrollment_transitions" ADD CONSTRAINT "enrollment_transitions_performed_by_user_id_fkey" FOREIGN KEY ("performed_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enrollment_transitions" ADD CONSTRAINT "enrollment_transitions_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enrollment_transitions" ADD CONSTRAINT "enrollment_transitions_school_id_student_id_fkey" FOREIGN KEY ("school_id", "student_id") REFERENCES "students"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enrollment_transitions" ADD CONSTRAINT "enrollment_transitions_school_id_from_enrollment_id_fkey" FOREIGN KEY ("school_id", "from_enrollment_id") REFERENCES "enrollments"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enrollment_transitions" ADD CONSTRAINT "enrollment_transitions_school_id_to_enrollment_id_fkey" FOREIGN KEY ("school_id", "to_enrollment_id") REFERENCES "enrollments"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enrollment_transitions" ADD CONSTRAINT "enrollment_transitions_school_id_from_unit_id_fkey" FOREIGN KEY ("school_id", "from_unit_id") REFERENCES "structure_units"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enrollment_transitions" ADD CONSTRAINT "enrollment_transitions_school_id_to_unit_id_fkey" FOREIGN KEY ("school_id", "to_unit_id") REFERENCES "structure_units"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enrollment_transitions" ADD CONSTRAINT "enrollment_transitions_school_id_batch_id_fkey" FOREIGN KEY ("school_id", "batch_id") REFERENCES "progression_batches"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- ---------------------------------------------------------------------------
-- Rules the schema language cannot express.
-- ---------------------------------------------------------------------------

ALTER TABLE "people"
  ADD CONSTRAINT "people_birth_check" CHECK ("date_of_birth" IS NULL OR "date_of_birth" < CURRENT_DATE);

ALTER TABLE "students"
  ADD CONSTRAINT "students_number_key_check" CHECK ("admission_number" IS NULL OR "admission_key" IS NOT NULL),
  -- Only a draft (or an archived draft) may lack an admission number.
  ADD CONSTRAINT "students_number_required_check" CHECK ("status" IN ('DRAFT', 'ARCHIVED') OR "admission_number" IS NOT NULL),
  ADD CONSTRAINT "students_extra_object_check" CHECK (jsonb_typeof("extra") = 'object'),
  ADD CONSTRAINT "students_archive_check" CHECK (("status" = 'ARCHIVED') = ("archived_at" IS NOT NULL)),
  ADD CONSTRAINT "students_photo_all_or_none_check" CHECK (
    ("photo_storage_key" IS NULL) = ("photo_content_type" IS NULL)
    AND ("photo_storage_key" IS NULL) = ("photo_size_bytes" IS NULL)
    AND ("photo_storage_key" IS NULL) = ("photo_sha256" IS NULL)
  );

ALTER TABLE "student_documents"
  ADD CONSTRAINT "student_documents_expiry_check" CHECK ("expires_on" IS NULL OR "issued_on" IS NULL OR "expires_on" >= "issued_on");

ALTER TABLE "student_guardians"
  ADD CONSTRAINT "student_guardians_dates_check" CHECK ("ended_on" IS NULL OR "ended_on" >= "started_on"),
  ADD CONSTRAINT "student_guardians_extra_object_check" CHECK (jsonb_typeof("extra") = 'object'),
  -- An ended relationship carries no live responsibility.
  ADD CONSTRAINT "student_guardians_ended_primary_check" CHECK ("ended_on" IS NULL OR NOT "is_primary_contact");

-- A person has one open relationship to a student at a time; history (ended rows) is unconstrained.
CREATE UNIQUE INDEX "student_guardians_one_open_key"
  ON "student_guardians" ("school_id", "student_id", "person_id") WHERE "ended_on" IS NULL;
-- A student has at most one primary contact at a time.
CREATE UNIQUE INDEX "student_guardians_one_primary_key"
  ON "student_guardians" ("school_id", "student_id") WHERE "ended_on" IS NULL AND "is_primary_contact";

ALTER TABLE "enrollments"
  ADD CONSTRAINT "enrollments_dates_check" CHECK ("ended_on" IS NULL OR "ended_on" >= "enrolled_on"),
  ADD CONSTRAINT "enrollments_ended_check" CHECK (("status" = 'ACTIVE') = ("ended_on" IS NULL));

-- One running enrolment per student per academic year. Years may run in parallel,
-- so this is per year, never per school. Ended enrolments are history.
CREATE UNIQUE INDEX "enrollments_one_active_key"
  ON "enrollments" ("school_id", "student_id", "academic_year_id") WHERE "status" = 'ACTIVE';

ALTER TABLE "progression_batches"
  ADD CONSTRAINT "progression_batches_count_check" CHECK ("student_count" > 0);

ALTER TABLE "enrollment_transitions"
  ADD CONSTRAINT "enrollment_transitions_ref_check" CHECK ("from_enrollment_id" IS NOT NULL OR "to_enrollment_id" IS NOT NULL);

INSERT INTO "school_role_permissions" ("school_id", "school_role_id", "permission")
SELECT role."school_id", role."id", p."permission"
FROM "school_roles" role
CROSS JOIN (VALUES
  ('school.students.read'), ('school.students.manage'),
  ('school.students.guardians.read'), ('school.students.guardians.manage'),
  ('school.students.documents.read'), ('school.students.documents.manage'),
  ('school.students.reports.read'),
  ('school.enrollments.read'), ('school.enrollments.manage'), ('school.progression.manage')
) AS p("permission")
WHERE role."key" = 'school_admin'
ON CONFLICT DO NOTHING;
