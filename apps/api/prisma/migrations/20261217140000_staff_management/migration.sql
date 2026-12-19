-- CreateEnum
CREATE TYPE "staff_status" AS ENUM ('ACTIVE', 'INACTIVE', 'LEFT', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "staff_type" AS ENUM ('TEACHING', 'NON_TEACHING');

-- CreateEnum
CREATE TYPE "staff_gender" AS ENUM ('FEMALE', 'MALE', 'OTHER');

-- CreateEnum
CREATE TYPE "department_status" AS ENUM ('ACTIVE', 'INACTIVE');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "audit_event_type" ADD VALUE 'STAFF_CHANGED';
ALTER TYPE "audit_event_type" ADD VALUE 'STAFF_DEPARTMENT_CHANGED';
ALTER TYPE "audit_event_type" ADD VALUE 'STAFF_DOCUMENT_CHANGED';
ALTER TYPE "audit_event_type" ADD VALUE 'TEACHING_ASSIGNMENT_CHANGED';

-- CreateTable
CREATE TABLE "staff_designations" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "name_key" TEXT NOT NULL,
    "status" "department_status" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "staff_designations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "staff" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "staff_number" TEXT,
    "staff_number_key" TEXT,
    "first_name" TEXT NOT NULL,
    "other_names" TEXT,
    "last_name" TEXT NOT NULL,
    "gender" "staff_gender",
    "date_of_birth" DATE,
    "email" TEXT,
    "phone" TEXT,
    "address_line" TEXT,
    "town" TEXT,
    "region" TEXT,
    "nationality" TEXT,
    "emergency_contact_name" TEXT,
    "emergency_contact_phone" TEXT,
    "staff_type" "staff_type" NOT NULL DEFAULT 'TEACHING',
    "designation_id" UUID,
    "date_joined" DATE,
    "date_left" DATE,
    "status" "staff_status" NOT NULL DEFAULT 'ACTIVE',
    "extra" JSONB NOT NULL DEFAULT '{}',
    "user_id" UUID,
    "account_linked_at" TIMESTAMPTZ(3),
    "photo_storage_key" TEXT,
    "photo_content_type" TEXT,
    "photo_size_bytes" INTEGER,
    "photo_sha256" TEXT,
    "photo_updated_at" TIMESTAMPTZ(3),
    "archived_at" TIMESTAMPTZ(3),
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "staff_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "staff_departments" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "name_key" TEXT NOT NULL,
    "description" TEXT,
    "status" "department_status" NOT NULL DEFAULT 'ACTIVE',
    "head_staff_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "staff_departments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "staff_department_members" (
    "school_id" UUID NOT NULL,
    "department_id" UUID NOT NULL,
    "staff_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "staff_department_members_pkey" PRIMARY KEY ("department_id","staff_id")
);

-- CreateTable
CREATE TABLE "staff_documents" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "staff_id" UUID NOT NULL,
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

    CONSTRAINT "staff_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "teaching_assignments" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "staff_id" UUID NOT NULL,
    "academic_year_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "offering_id" UUID,
    "started_on" DATE NOT NULL,
    "ended_on" DATE,
    "note" TEXT,
    "created_by_user_id" UUID,
    "ended_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "teaching_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "staff_designations_school_id_id_key" ON "staff_designations"("school_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "staff_designations_school_id_name_key_key" ON "staff_designations"("school_id", "name_key");

-- CreateIndex
CREATE UNIQUE INDEX "staff_photo_storage_key_key" ON "staff"("photo_storage_key");

-- CreateIndex
CREATE INDEX "staff_school_id_status_idx" ON "staff"("school_id", "status");

-- CreateIndex
CREATE INDEX "staff_school_id_last_name_first_name_idx" ON "staff"("school_id", "last_name", "first_name");

-- CreateIndex
CREATE UNIQUE INDEX "staff_school_id_id_key" ON "staff"("school_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "staff_school_id_staff_number_key_key" ON "staff"("school_id", "staff_number_key");

-- CreateIndex
CREATE UNIQUE INDEX "staff_school_id_user_id_key" ON "staff"("school_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "staff_departments_school_id_id_key" ON "staff_departments"("school_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "staff_departments_school_id_name_key_key" ON "staff_departments"("school_id", "name_key");

-- CreateIndex
CREATE INDEX "staff_department_members_school_id_staff_id_idx" ON "staff_department_members"("school_id", "staff_id");

-- CreateIndex
CREATE UNIQUE INDEX "staff_documents_storage_key_key" ON "staff_documents"("storage_key");

-- CreateIndex
CREATE INDEX "staff_documents_school_id_staff_id_idx" ON "staff_documents"("school_id", "staff_id");

-- CreateIndex
CREATE UNIQUE INDEX "staff_documents_school_id_id_key" ON "staff_documents"("school_id", "id");

-- CreateIndex
CREATE INDEX "teaching_assignments_school_id_academic_year_id_idx" ON "teaching_assignments"("school_id", "academic_year_id");

-- CreateIndex
CREATE INDEX "teaching_assignments_school_id_staff_id_idx" ON "teaching_assignments"("school_id", "staff_id");

-- CreateIndex
CREATE INDEX "teaching_assignments_school_id_unit_id_idx" ON "teaching_assignments"("school_id", "unit_id");

-- CreateIndex
CREATE UNIQUE INDEX "teaching_assignments_school_id_id_key" ON "teaching_assignments"("school_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "subject_offerings_school_id_id_unit_id_key" ON "subject_offerings"("school_id", "id", "unit_id");

-- AddForeignKey
ALTER TABLE "staff_designations" ADD CONSTRAINT "staff_designations_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff" ADD CONSTRAINT "staff_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff" ADD CONSTRAINT "staff_school_id_designation_id_fkey" FOREIGN KEY ("school_id", "designation_id") REFERENCES "staff_designations"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff" ADD CONSTRAINT "staff_user_id_school_id_fkey" FOREIGN KEY ("user_id", "school_id") REFERENCES "school_memberships"("user_id", "school_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_departments" ADD CONSTRAINT "staff_departments_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_departments" ADD CONSTRAINT "staff_departments_school_id_head_staff_id_fkey" FOREIGN KEY ("school_id", "head_staff_id") REFERENCES "staff"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_department_members" ADD CONSTRAINT "staff_department_members_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_department_members" ADD CONSTRAINT "staff_department_members_school_id_department_id_fkey" FOREIGN KEY ("school_id", "department_id") REFERENCES "staff_departments"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_department_members" ADD CONSTRAINT "staff_department_members_school_id_staff_id_fkey" FOREIGN KEY ("school_id", "staff_id") REFERENCES "staff"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_documents" ADD CONSTRAINT "staff_documents_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_documents" ADD CONSTRAINT "staff_documents_school_id_staff_id_fkey" FOREIGN KEY ("school_id", "staff_id") REFERENCES "staff"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "teaching_assignments" ADD CONSTRAINT "teaching_assignments_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "teaching_assignments" ADD CONSTRAINT "teaching_assignments_school_id_staff_id_fkey" FOREIGN KEY ("school_id", "staff_id") REFERENCES "staff"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "teaching_assignments" ADD CONSTRAINT "teaching_assignments_school_id_academic_year_id_fkey" FOREIGN KEY ("school_id", "academic_year_id") REFERENCES "academic_years"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "teaching_assignments" ADD CONSTRAINT "teaching_assignments_school_id_unit_id_fkey" FOREIGN KEY ("school_id", "unit_id") REFERENCES "structure_units"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "teaching_assignments" ADD CONSTRAINT "teaching_assignments_school_id_offering_id_unit_id_fkey" FOREIGN KEY ("school_id", "offering_id", "unit_id") REFERENCES "subject_offerings"("school_id", "id", "unit_id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- Rules the schema language cannot express.
-- ---------------------------------------------------------------------------

ALTER TABLE "staff"
  ADD CONSTRAINT "staff_dates_check" CHECK ("date_left" IS NULL OR "date_joined" IS NULL OR "date_left" >= "date_joined"),
  ADD CONSTRAINT "staff_birth_check" CHECK ("date_of_birth" IS NULL OR "date_of_birth" < CURRENT_DATE),
  ADD CONSTRAINT "staff_number_key_check" CHECK ("staff_number" IS NULL OR "staff_number_key" IS NOT NULL),
  ADD CONSTRAINT "staff_extra_object_check" CHECK (jsonb_typeof("extra") = 'object'),
  ADD CONSTRAINT "staff_photo_all_or_none_check" CHECK (
    ("photo_storage_key" IS NULL) = ("photo_content_type" IS NULL)
    AND ("photo_storage_key" IS NULL) = ("photo_size_bytes" IS NULL)
    AND ("photo_storage_key" IS NULL) = ("photo_sha256" IS NULL)
  );

ALTER TABLE "staff_documents"
  ADD CONSTRAINT "staff_documents_expiry_check" CHECK ("expires_on" IS NULL OR "issued_on" IS NULL OR "expires_on" >= "issued_on");

ALTER TABLE "teaching_assignments"
  ADD CONSTRAINT "teaching_assignments_dates_check" CHECK ("ended_on" IS NULL OR "ended_on" >= "started_on");

-- A person holds a given class or offering once at a time in a year. History
-- (ended rows) is unconstrained. An assignment to a whole unit has no offering.
CREATE UNIQUE INDEX "teaching_assignments_one_open_key"
  ON "teaching_assignments" ("school_id", "staff_id", "academic_year_id", "unit_id", COALESCE("offering_id", '00000000-0000-0000-0000-000000000000'::uuid))
  WHERE "ended_on" IS NULL;

INSERT INTO "school_role_permissions" ("school_id", "school_role_id", "permission")
SELECT role."school_id", role."id", p."permission"
FROM "school_roles" role
CROSS JOIN (VALUES
  ('school.staff.read'), ('school.staff.manage'), ('school.staff.accounts.manage'), ('school.staff.departments.manage'),
  ('school.staff.documents.read'), ('school.staff.documents.manage'), ('school.staff.reports.read'),
  ('school.teaching.read'), ('school.teaching.manage')
) AS p("permission")
WHERE role."key" = 'school_admin'
ON CONFLICT DO NOTHING;
