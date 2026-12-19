-- CreateEnum
CREATE TYPE "academic_year_status" AS ENUM ('DRAFT', 'UPCOMING', 'ACTIVE', 'COMPLETED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "subject_status" AS ENUM ('ACTIVE', 'INACTIVE');

-- CreateEnum
CREATE TYPE "unit_status" AS ENUM ('ACTIVE', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "offering_requirement" AS ENUM ('COMPULSORY', 'ELECTIVE');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "audit_event_type" ADD VALUE 'SCHOOL_PROFILE_UPDATED';
ALTER TYPE "audit_event_type" ADD VALUE 'ACADEMIC_YEAR_CHANGED';
ALTER TYPE "audit_event_type" ADD VALUE 'ACADEMIC_PERIOD_CHANGED';
ALTER TYPE "audit_event_type" ADD VALUE 'STRUCTURE_CHANGED';
ALTER TYPE "audit_event_type" ADD VALUE 'SUBJECT_CHANGED';

-- CreateTable
CREATE TABLE "school_profiles" (
    "school_id" UUID NOT NULL,
    "short_name" TEXT,
    "motto" TEXT,
    "official_email" TEXT,
    "official_phone" TEXT,
    "website" TEXT,
    "country_code" TEXT NOT NULL DEFAULT 'GH',
    "region" TEXT,
    "district" TEXT,
    "town" TEXT,
    "address_line" TEXT,
    "digital_address" TEXT,
    "time_zone" TEXT NOT NULL DEFAULT 'Africa/Accra',
    "currency_code" TEXT NOT NULL DEFAULT 'GHS',
    "locale" TEXT NOT NULL DEFAULT 'en-GH',
    "date_format" TEXT NOT NULL DEFAULT 'DD/MM/YYYY',
    "week_starts_on" INTEGER NOT NULL DEFAULT 1,
    "working_days" INTEGER[] DEFAULT ARRAY[1, 2, 3, 4, 5]::INTEGER[],
    "uses_academic_periods" BOOLEAN NOT NULL DEFAULT true,
    "allow_overlapping_years" BOOLEAN NOT NULL DEFAULT false,
    "year_naming" TEXT NOT NULL DEFAULT 'SPAN',
    "primary_color" TEXT,
    "logo_storage_key" TEXT,
    "logo_content_type" TEXT,
    "logo_size_bytes" INTEGER,
    "logo_sha256" TEXT,
    "logo_updated_at" TIMESTAMPTZ(3),
    "confirmed_at" TIMESTAMPTZ(3),
    "confirmed_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "school_profiles_pkey" PRIMARY KEY ("school_id")
);

-- CreateTable
CREATE TABLE "academic_years" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "name_key" TEXT NOT NULL,
    "status" "academic_year_status" NOT NULL DEFAULT 'DRAFT',
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "activated_at" TIMESTAMPTZ(3),
    "completed_at" TIMESTAMPTZ(3),
    "archived_at" TIMESTAMPTZ(3),
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "academic_years_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "academic_periods" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "academic_year_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "name_key" TEXT NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "academic_periods_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "structure_kinds" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "name_key" TEXT NOT NULL,
    "plural_name" TEXT NOT NULL,
    "rank" INTEGER NOT NULL,
    "year_scoped" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "structure_kinds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "structure_units" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "kind_id" UUID NOT NULL,
    "academic_year_id" UUID,
    "name" TEXT NOT NULL,
    "name_key" TEXT NOT NULL,
    "code" TEXT,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "status" "unit_status" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "structure_units_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "structure_unit_links" (
    "school_id" UUID NOT NULL,
    "parent_id" UUID NOT NULL,
    "child_id" UUID NOT NULL,

    CONSTRAINT "structure_unit_links_pkey" PRIMARY KEY ("parent_id","child_id")
);

-- CreateTable
CREATE TABLE "subject_categories" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "name_key" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "subject_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "subjects" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "name_key" TEXT NOT NULL,
    "code" TEXT,
    "code_key" TEXT,
    "description" TEXT,
    "category_id" UUID,
    "status" "subject_status" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "subjects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "subject_offerings" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "subject_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "requirement" "offering_requirement" NOT NULL DEFAULT 'COMPULSORY',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "subject_offerings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "school_profiles_logo_storage_key_key" ON "school_profiles"("logo_storage_key");

-- CreateIndex
CREATE INDEX "academic_years_school_id_status_idx" ON "academic_years"("school_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "academic_years_school_id_id_key" ON "academic_years"("school_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "academic_years_school_id_name_key_key" ON "academic_years"("school_id", "name_key");

-- CreateIndex
CREATE INDEX "academic_periods_school_id_idx" ON "academic_periods"("school_id");

-- CreateIndex
CREATE UNIQUE INDEX "academic_periods_school_id_id_key" ON "academic_periods"("school_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "academic_periods_academic_year_id_name_key_key" ON "academic_periods"("academic_year_id", "name_key");

-- CreateIndex
CREATE INDEX "structure_kinds_school_id_rank_idx" ON "structure_kinds"("school_id", "rank");

-- CreateIndex
CREATE UNIQUE INDEX "structure_kinds_school_id_id_key" ON "structure_kinds"("school_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "structure_kinds_school_id_name_key_key" ON "structure_kinds"("school_id", "name_key");

-- CreateIndex
CREATE INDEX "structure_units_school_id_kind_id_idx" ON "structure_units"("school_id", "kind_id");

-- CreateIndex
CREATE INDEX "structure_units_school_id_academic_year_id_idx" ON "structure_units"("school_id", "academic_year_id");

-- CreateIndex
CREATE UNIQUE INDEX "structure_units_school_id_id_key" ON "structure_units"("school_id", "id");

-- CreateIndex
CREATE INDEX "structure_unit_links_school_id_child_id_idx" ON "structure_unit_links"("school_id", "child_id");

-- CreateIndex
CREATE UNIQUE INDEX "subject_categories_school_id_id_key" ON "subject_categories"("school_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "subject_categories_school_id_name_key_key" ON "subject_categories"("school_id", "name_key");

-- CreateIndex
CREATE UNIQUE INDEX "subjects_school_id_id_key" ON "subjects"("school_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "subjects_school_id_name_key_key" ON "subjects"("school_id", "name_key");

-- CreateIndex
CREATE UNIQUE INDEX "subjects_school_id_code_key_key" ON "subjects"("school_id", "code_key");

-- CreateIndex
CREATE INDEX "subject_offerings_school_id_unit_id_idx" ON "subject_offerings"("school_id", "unit_id");

-- CreateIndex
CREATE UNIQUE INDEX "subject_offerings_school_id_id_key" ON "subject_offerings"("school_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "subject_offerings_subject_id_unit_id_key" ON "subject_offerings"("subject_id", "unit_id");

-- AddForeignKey
ALTER TABLE "school_profiles" ADD CONSTRAINT "school_profiles_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "academic_years" ADD CONSTRAINT "academic_years_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "academic_periods" ADD CONSTRAINT "academic_periods_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "academic_periods" ADD CONSTRAINT "academic_periods_school_id_academic_year_id_fkey" FOREIGN KEY ("school_id", "academic_year_id") REFERENCES "academic_years"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "structure_kinds" ADD CONSTRAINT "structure_kinds_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "structure_units" ADD CONSTRAINT "structure_units_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "structure_units" ADD CONSTRAINT "structure_units_school_id_kind_id_fkey" FOREIGN KEY ("school_id", "kind_id") REFERENCES "structure_kinds"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "structure_units" ADD CONSTRAINT "structure_units_school_id_academic_year_id_fkey" FOREIGN KEY ("school_id", "academic_year_id") REFERENCES "academic_years"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "structure_unit_links" ADD CONSTRAINT "structure_unit_links_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "structure_unit_links" ADD CONSTRAINT "structure_unit_links_school_id_parent_id_fkey" FOREIGN KEY ("school_id", "parent_id") REFERENCES "structure_units"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "structure_unit_links" ADD CONSTRAINT "structure_unit_links_school_id_child_id_fkey" FOREIGN KEY ("school_id", "child_id") REFERENCES "structure_units"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subject_categories" ADD CONSTRAINT "subject_categories_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subjects" ADD CONSTRAINT "subjects_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subjects" ADD CONSTRAINT "subjects_school_id_category_id_fkey" FOREIGN KEY ("school_id", "category_id") REFERENCES "subject_categories"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subject_offerings" ADD CONSTRAINT "subject_offerings_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subject_offerings" ADD CONSTRAINT "subject_offerings_school_id_subject_id_fkey" FOREIGN KEY ("school_id", "subject_id") REFERENCES "subjects"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subject_offerings" ADD CONSTRAINT "subject_offerings_school_id_unit_id_fkey" FOREIGN KEY ("school_id", "unit_id") REFERENCES "structure_units"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Rules the database holds regardless of the application.
-- ---------------------------------------------------------------------------

ALTER TABLE "school_profiles"
  ADD CONSTRAINT "school_profiles_country_code_check" CHECK ("country_code" ~ '^[A-Z]{2}$'),
  ADD CONSTRAINT "school_profiles_currency_code_check" CHECK ("currency_code" ~ '^[A-Z]{3}$'),
  ADD CONSTRAINT "school_profiles_week_starts_on_check" CHECK ("week_starts_on" BETWEEN 1 AND 7),
  ADD CONSTRAINT "school_profiles_working_days_check"
    CHECK (cardinality("working_days") BETWEEN 1 AND 7 AND "working_days" <@ ARRAY[1, 2, 3, 4, 5, 6, 7]),
  ADD CONSTRAINT "school_profiles_year_naming_check" CHECK ("year_naming" IN ('SPAN', 'START', 'CUSTOM')),
  ADD CONSTRAINT "school_profiles_primary_color_check" CHECK ("primary_color" IS NULL OR "primary_color" ~ '^#[0-9A-Fa-f]{6}$'),
  ADD CONSTRAINT "school_profiles_logo_check" CHECK (
    ("logo_storage_key" IS NULL AND "logo_content_type" IS NULL AND "logo_size_bytes" IS NULL AND "logo_sha256" IS NULL)
    OR ("logo_storage_key" IS NOT NULL AND "logo_content_type" IS NOT NULL AND "logo_size_bytes" > 0 AND "logo_sha256" IS NOT NULL)
  );

ALTER TABLE "academic_years"
  ADD CONSTRAINT "academic_years_dates_check" CHECK ("end_date" > "start_date");

ALTER TABLE "academic_periods"
  ADD CONSTRAINT "academic_periods_dates_check" CHECK ("end_date" >= "start_date");

ALTER TABLE "structure_kinds"
  ADD CONSTRAINT "structure_kinds_rank_check" CHECK ("rank" >= 0);

ALTER TABLE "structure_unit_links"
  ADD CONSTRAINT "structure_unit_links_not_self_check" CHECK ("parent_id" <> "child_id");

-- ---------------------------------------------------------------------------
-- Existing schools: a settings row seeded from the registration they were
-- approved from, and the new school permissions on their administrator role.
-- (The application grants both to new schools at approval.)
-- ---------------------------------------------------------------------------

INSERT INTO "school_profiles"
  ("school_id", "official_email", "official_phone", "website", "country_code", "region", "district", "town",
   "address_line", "digital_address", "updated_at")
SELECT s."id", r."school_email", r."school_phone", r."website", COALESCE(r."country_code", 'GH'), r."region", r."district", r."town",
       r."address_line", r."digital_address", CURRENT_TIMESTAMP
FROM "schools" s
LEFT JOIN "school_registrations" r ON r."school_id" = s."id"
ON CONFLICT ("school_id") DO NOTHING;

INSERT INTO "school_role_permissions" ("school_id", "school_role_id", "permission")
SELECT role."school_id", role."id", p."permission"
FROM "school_roles" role
CROSS JOIN (VALUES
  ('school.settings.read'), ('school.settings.manage'), ('school.academic.read'), ('school.calendar.manage'),
  ('school.structure.manage'), ('school.subjects.manage'), ('school.setup.complete'), ('school.history.read')
) AS p("permission")
WHERE role."key" = 'school_admin'
ON CONFLICT DO NOTHING;

-- A unit's name is unique among its siblings of the same kind (and year, for
-- year-scoped kinds). Two partial indexes because NULLs never compare equal.
CREATE UNIQUE INDEX "structure_units_name_persistent_key"
  ON "structure_units" ("school_id", "kind_id", "name_key") WHERE "academic_year_id" IS NULL;
CREATE UNIQUE INDEX "structure_units_name_in_year_key"
  ON "structure_units" ("school_id", "kind_id", "academic_year_id", "name_key") WHERE "academic_year_id" IS NOT NULL;
