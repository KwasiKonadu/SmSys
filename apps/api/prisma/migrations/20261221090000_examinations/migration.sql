-- CreateEnum
CREATE TYPE "exam_status" AS ENUM ('DRAFT', 'ACTIVE', 'CLOSED');

-- CreateEnum
CREATE TYPE "exam_absent_policy" AS ENUM ('ZERO', 'EXCLUDE', 'INCOMPLETE');

-- CreateEnum
CREATE TYPE "exam_score_state" AS ENUM ('ENTERED', 'ABSENT', 'EXEMPT');

-- CreateEnum
CREATE TYPE "exam_result_status" AS ENUM ('INCOMPLETE', 'CALCULATED', 'UNDER_REVIEW', 'APPROVED', 'FINALIZED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "audit_event_type" ADD VALUE 'EXAM_CONFIGURATION_CHANGED';
ALTER TYPE "audit_event_type" ADD VALUE 'GRADING_CONFIGURATION_CHANGED';
ALTER TYPE "audit_event_type" ADD VALUE 'EXAM_SCORES_ENTERED';
ALTER TYPE "audit_event_type" ADD VALUE 'EXAM_RESULTS_CALCULATED';
ALTER TYPE "audit_event_type" ADD VALUE 'EXAM_RESULTS_REVIEWED';
ALTER TYPE "audit_event_type" ADD VALUE 'EXAM_RESULTS_APPROVED';
ALTER TYPE "audit_event_type" ADD VALUE 'EXAM_RESULTS_FINALIZED';
ALTER TYPE "audit_event_type" ADD VALUE 'EXAM_RESULT_CORRECTED';
ALTER TYPE "audit_event_type" ADD VALUE 'EXAM_EXPORTED';

-- CreateTable
CREATE TABLE "assessment_categories" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "name_key" TEXT NOT NULL,
    "description" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "assessment_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "grading_systems" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "name_key" TEXT NOT NULL,
    "description" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "grading_systems_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "grading_versions" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "grading_system_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "note" TEXT,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "grading_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "grade_bands" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "label" TEXT NOT NULL,
    "description" TEXT,
    "min_score" DECIMAL(5,2) NOT NULL,
    "grade_points" DECIMAL(5,2),
    "remark" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "grade_bands_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "examinations" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "academic_year_id" UUID NOT NULL,
    "academic_period_id" UUID,
    "name" TEXT NOT NULL,
    "name_key" TEXT NOT NULL,
    "description" TEXT,
    "status" "exam_status" NOT NULL DEFAULT 'DRAFT',
    "grading_system_id" UUID,
    "absent_policy" "exam_absent_policy" NOT NULL DEFAULT 'INCOMPLETE',
    "starts_on" DATE NOT NULL,
    "ends_on" DATE NOT NULL,
    "activated_at" TIMESTAMPTZ(3),
    "closed_at" TIMESTAMPTZ(3),
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "examinations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "examination_units" (
    "school_id" UUID NOT NULL,
    "examination_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,

    CONSTRAINT "examination_units_pkey" PRIMARY KEY ("examination_id","unit_id")
);

-- CreateTable
CREATE TABLE "examination_subjects" (
    "school_id" UUID NOT NULL,
    "examination_id" UUID NOT NULL,
    "subject_id" UUID NOT NULL,

    CONSTRAINT "examination_subjects_pkey" PRIMARY KEY ("examination_id","subject_id")
);

-- CreateTable
CREATE TABLE "exam_components" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "examination_id" UUID NOT NULL,
    "category_id" UUID,
    "name" TEXT NOT NULL,
    "name_key" TEXT NOT NULL,
    "max_score" DECIMAL(7,2) NOT NULL,
    "weight" DECIMAL(5,2) NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "exam_components_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "exam_component_subjects" (
    "school_id" UUID NOT NULL,
    "component_id" UUID NOT NULL,
    "subject_id" UUID NOT NULL,

    CONSTRAINT "exam_component_subjects_pkey" PRIMARY KEY ("component_id","subject_id")
);

-- CreateTable
CREATE TABLE "exam_scores" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "examination_id" UUID NOT NULL,
    "academic_year_id" UUID NOT NULL,
    "component_id" UUID NOT NULL,
    "subject_id" UUID NOT NULL,
    "enrollment_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "state" "exam_score_state" NOT NULL,
    "score" DECIMAL(7,2),
    "entered_by_user_id" UUID NOT NULL,
    "updated_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "exam_scores_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "exam_results" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "examination_id" UUID NOT NULL,
    "academic_year_id" UUID NOT NULL,
    "subject_id" UUID NOT NULL,
    "enrollment_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "status" "exam_result_status" NOT NULL,
    "stale" BOOLEAN NOT NULL DEFAULT false,
    "total" DECIMAL(7,2),
    "grade_label" TEXT,
    "grade_description" TEXT,
    "grade_points" DECIMAL(5,2),
    "grade_remark" TEXT,
    "grading_version_id" UUID,
    "absent_policy" "exam_absent_policy" NOT NULL,
    "breakdown" JSONB NOT NULL,
    "incomplete_reasons" JSONB NOT NULL,
    "calculated_by_user_id" UUID NOT NULL,
    "calculated_at" TIMESTAMPTZ(3) NOT NULL,
    "reviewed_by_user_id" UUID,
    "reviewed_at" TIMESTAMPTZ(3),
    "approved_by_user_id" UUID,
    "approved_at" TIMESTAMPTZ(3),
    "finalized_by_user_id" UUID,
    "finalized_at" TIMESTAMPTZ(3),
    "correction_count" INTEGER NOT NULL DEFAULT 0,
    "last_corrected_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "exam_results_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "exam_result_corrections" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "result_id" UUID NOT NULL,
    "component_id" UUID NOT NULL,
    "component_name" TEXT NOT NULL,
    "previous_state" "exam_score_state" NOT NULL,
    "previous_score" DECIMAL(7,2),
    "new_state" "exam_score_state" NOT NULL,
    "new_score" DECIMAL(7,2),
    "previous_total" DECIMAL(7,2),
    "previous_grade" TEXT,
    "new_total" DECIMAL(7,2),
    "new_grade" TEXT,
    "reason" TEXT NOT NULL,
    "corrected_by_user_id" UUID NOT NULL,
    "corrected_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "exam_result_corrections_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "assessment_categories_school_id_id_key" ON "assessment_categories"("school_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "assessment_categories_school_id_name_key_key" ON "assessment_categories"("school_id", "name_key");

-- CreateIndex
CREATE UNIQUE INDEX "grading_systems_school_id_id_key" ON "grading_systems"("school_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "grading_systems_school_id_name_key_key" ON "grading_systems"("school_id", "name_key");

-- CreateIndex
CREATE UNIQUE INDEX "grading_versions_school_id_id_key" ON "grading_versions"("school_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "grading_versions_grading_system_id_version_key" ON "grading_versions"("grading_system_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "grade_bands_version_id_min_score_key" ON "grade_bands"("version_id", "min_score");

-- CreateIndex
CREATE UNIQUE INDEX "grade_bands_version_id_label_key" ON "grade_bands"("version_id", "label");

-- CreateIndex
CREATE INDEX "examinations_school_id_academic_year_id_idx" ON "examinations"("school_id", "academic_year_id");

-- CreateIndex
CREATE UNIQUE INDEX "examinations_school_id_id_key" ON "examinations"("school_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "examinations_school_id_id_academic_year_id_key" ON "examinations"("school_id", "id", "academic_year_id");

-- CreateIndex
CREATE UNIQUE INDEX "examinations_school_id_academic_year_id_name_key_key" ON "examinations"("school_id", "academic_year_id", "name_key");

-- CreateIndex
CREATE UNIQUE INDEX "exam_components_school_id_id_key" ON "exam_components"("school_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "exam_components_school_id_id_examination_id_key" ON "exam_components"("school_id", "id", "examination_id");

-- CreateIndex
CREATE UNIQUE INDEX "exam_components_examination_id_name_key_key" ON "exam_components"("examination_id", "name_key");

-- CreateIndex
CREATE INDEX "exam_scores_school_id_examination_id_subject_id_unit_id_idx" ON "exam_scores"("school_id", "examination_id", "subject_id", "unit_id");

-- CreateIndex
CREATE INDEX "exam_scores_school_id_enrollment_id_idx" ON "exam_scores"("school_id", "enrollment_id");

-- CreateIndex
CREATE UNIQUE INDEX "exam_scores_component_id_subject_id_enrollment_id_key" ON "exam_scores"("component_id", "subject_id", "enrollment_id");

-- CreateIndex
CREATE INDEX "exam_results_school_id_examination_id_subject_id_unit_id_idx" ON "exam_results"("school_id", "examination_id", "subject_id", "unit_id");

-- CreateIndex
CREATE INDEX "exam_results_school_id_enrollment_id_idx" ON "exam_results"("school_id", "enrollment_id");

-- CreateIndex
CREATE INDEX "exam_results_school_id_student_id_idx" ON "exam_results"("school_id", "student_id");

-- CreateIndex
CREATE UNIQUE INDEX "exam_results_school_id_id_key" ON "exam_results"("school_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "exam_results_examination_id_subject_id_enrollment_id_key" ON "exam_results"("examination_id", "subject_id", "enrollment_id");

-- CreateIndex
CREATE INDEX "exam_result_corrections_school_id_result_id_idx" ON "exam_result_corrections"("school_id", "result_id");

-- CreateIndex
CREATE UNIQUE INDEX "academic_periods_school_id_id_academic_year_id_key" ON "academic_periods"("school_id", "id", "academic_year_id");

-- AddForeignKey
ALTER TABLE "assessment_categories" ADD CONSTRAINT "assessment_categories_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grading_systems" ADD CONSTRAINT "grading_systems_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grading_versions" ADD CONSTRAINT "grading_versions_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grading_versions" ADD CONSTRAINT "grading_versions_school_id_grading_system_id_fkey" FOREIGN KEY ("school_id", "grading_system_id") REFERENCES "grading_systems"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grade_bands" ADD CONSTRAINT "grade_bands_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grade_bands" ADD CONSTRAINT "grade_bands_school_id_version_id_fkey" FOREIGN KEY ("school_id", "version_id") REFERENCES "grading_versions"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "examinations" ADD CONSTRAINT "examinations_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "examinations" ADD CONSTRAINT "examinations_school_id_academic_year_id_fkey" FOREIGN KEY ("school_id", "academic_year_id") REFERENCES "academic_years"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "examinations" ADD CONSTRAINT "examinations_school_id_academic_period_id_academic_year_id_fkey" FOREIGN KEY ("school_id", "academic_period_id", "academic_year_id") REFERENCES "academic_periods"("school_id", "id", "academic_year_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "examinations" ADD CONSTRAINT "examinations_school_id_grading_system_id_fkey" FOREIGN KEY ("school_id", "grading_system_id") REFERENCES "grading_systems"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "examination_units" ADD CONSTRAINT "examination_units_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "examination_units" ADD CONSTRAINT "examination_units_school_id_examination_id_fkey" FOREIGN KEY ("school_id", "examination_id") REFERENCES "examinations"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "examination_units" ADD CONSTRAINT "examination_units_school_id_unit_id_fkey" FOREIGN KEY ("school_id", "unit_id") REFERENCES "structure_units"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "examination_subjects" ADD CONSTRAINT "examination_subjects_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "examination_subjects" ADD CONSTRAINT "examination_subjects_school_id_examination_id_fkey" FOREIGN KEY ("school_id", "examination_id") REFERENCES "examinations"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "examination_subjects" ADD CONSTRAINT "examination_subjects_school_id_subject_id_fkey" FOREIGN KEY ("school_id", "subject_id") REFERENCES "subjects"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_components" ADD CONSTRAINT "exam_components_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_components" ADD CONSTRAINT "exam_components_school_id_examination_id_fkey" FOREIGN KEY ("school_id", "examination_id") REFERENCES "examinations"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_components" ADD CONSTRAINT "exam_components_school_id_category_id_fkey" FOREIGN KEY ("school_id", "category_id") REFERENCES "assessment_categories"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_component_subjects" ADD CONSTRAINT "exam_component_subjects_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_component_subjects" ADD CONSTRAINT "exam_component_subjects_school_id_component_id_fkey" FOREIGN KEY ("school_id", "component_id") REFERENCES "exam_components"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_component_subjects" ADD CONSTRAINT "exam_component_subjects_school_id_subject_id_fkey" FOREIGN KEY ("school_id", "subject_id") REFERENCES "subjects"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_scores" ADD CONSTRAINT "exam_scores_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_scores" ADD CONSTRAINT "exam_scores_school_id_examination_id_academic_year_id_fkey" FOREIGN KEY ("school_id", "examination_id", "academic_year_id") REFERENCES "examinations"("school_id", "id", "academic_year_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_scores" ADD CONSTRAINT "exam_scores_school_id_component_id_examination_id_fkey" FOREIGN KEY ("school_id", "component_id", "examination_id") REFERENCES "exam_components"("school_id", "id", "examination_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_scores" ADD CONSTRAINT "exam_scores_school_id_subject_id_fkey" FOREIGN KEY ("school_id", "subject_id") REFERENCES "subjects"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_scores" ADD CONSTRAINT "exam_scores_school_id_enrollment_id_student_id_academic_ye_fkey" FOREIGN KEY ("school_id", "enrollment_id", "student_id", "academic_year_id") REFERENCES "enrollments"("school_id", "id", "student_id", "academic_year_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_scores" ADD CONSTRAINT "exam_scores_school_id_unit_id_fkey" FOREIGN KEY ("school_id", "unit_id") REFERENCES "structure_units"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_scores" ADD CONSTRAINT "exam_scores_academic_year_id_fkey" FOREIGN KEY ("academic_year_id") REFERENCES "academic_years"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_results" ADD CONSTRAINT "exam_results_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_results" ADD CONSTRAINT "exam_results_school_id_examination_id_academic_year_id_fkey" FOREIGN KEY ("school_id", "examination_id", "academic_year_id") REFERENCES "examinations"("school_id", "id", "academic_year_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_results" ADD CONSTRAINT "exam_results_school_id_subject_id_fkey" FOREIGN KEY ("school_id", "subject_id") REFERENCES "subjects"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_results" ADD CONSTRAINT "exam_results_school_id_enrollment_id_student_id_academic_y_fkey" FOREIGN KEY ("school_id", "enrollment_id", "student_id", "academic_year_id") REFERENCES "enrollments"("school_id", "id", "student_id", "academic_year_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_results" ADD CONSTRAINT "exam_results_school_id_unit_id_fkey" FOREIGN KEY ("school_id", "unit_id") REFERENCES "structure_units"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_results" ADD CONSTRAINT "exam_results_school_id_grading_version_id_fkey" FOREIGN KEY ("school_id", "grading_version_id") REFERENCES "grading_versions"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_results" ADD CONSTRAINT "exam_results_academic_year_id_fkey" FOREIGN KEY ("academic_year_id") REFERENCES "academic_years"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_result_corrections" ADD CONSTRAINT "exam_result_corrections_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_result_corrections" ADD CONSTRAINT "exam_result_corrections_school_id_result_id_fkey" FOREIGN KEY ("school_id", "result_id") REFERENCES "exam_results"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- Rules the database keeps itself, so application checks are not the only protection.
-- ---------------------------------------------------------------------------

ALTER TABLE "assessment_categories" ADD CONSTRAINT "assessment_categories_name_check" CHECK (btrim("name") <> '');
ALTER TABLE "grading_systems" ADD CONSTRAINT "grading_systems_name_check" CHECK (btrim("name") <> '');
ALTER TABLE "examinations" ADD CONSTRAINT "examinations_name_check" CHECK (btrim("name") <> '');
ALTER TABLE "examinations" ADD CONSTRAINT "examinations_dates_check" CHECK ("ends_on" >= "starts_on");
ALTER TABLE "examinations" ADD CONSTRAINT "examinations_active_check" CHECK ("status" = 'DRAFT' OR ("grading_system_id" IS NOT NULL AND "activated_at" IS NOT NULL));
ALTER TABLE "exam_components" ADD CONSTRAINT "exam_components_name_check" CHECK (btrim("name") <> '');
ALTER TABLE "exam_components" ADD CONSTRAINT "exam_components_max_check" CHECK ("max_score" > 0 AND "max_score" <= 1000);
ALTER TABLE "exam_components" ADD CONSTRAINT "exam_components_weight_check" CHECK ("weight" > 0 AND "weight" <= 100);
ALTER TABLE "grade_bands" ADD CONSTRAINT "grade_bands_label_check" CHECK (btrim("label") <> '');
ALTER TABLE "grade_bands" ADD CONSTRAINT "grade_bands_min_check" CHECK ("min_score" >= 0 AND "min_score" < 100);
ALTER TABLE "grade_bands" ADD CONSTRAINT "grade_bands_points_check" CHECK ("grade_points" IS NULL OR "grade_points" >= 0);
ALTER TABLE "exam_scores" ADD CONSTRAINT "exam_scores_state_check" CHECK (
  ("state" = 'ENTERED' AND "score" IS NOT NULL AND "score" >= 0) OR ("state" <> 'ENTERED' AND "score" IS NULL)
);
ALTER TABLE "exam_results" ADD CONSTRAINT "exam_results_calculated_check" CHECK (
  ("status" = 'INCOMPLETE' AND "total" IS NULL AND "grade_label" IS NULL)
  OR ("status" <> 'INCOMPLETE' AND "total" IS NOT NULL AND "total" >= 0 AND "total" <= 100 AND "grade_label" IS NOT NULL AND "grading_version_id" IS NOT NULL)
);
ALTER TABLE "exam_results" ADD CONSTRAINT "exam_results_lifecycle_check" CHECK (
  ("status" NOT IN ('UNDER_REVIEW', 'APPROVED', 'FINALIZED') OR ("reviewed_at" IS NOT NULL AND "reviewed_by_user_id" IS NOT NULL))
  AND ("status" NOT IN ('APPROVED', 'FINALIZED') OR ("approved_at" IS NOT NULL AND "approved_by_user_id" IS NOT NULL))
  AND ("status" <> 'FINALIZED' OR ("finalized_at" IS NOT NULL AND "finalized_by_user_id" IS NOT NULL))
);
ALTER TABLE "exam_result_corrections" ADD CONSTRAINT "exam_result_corrections_reason_check" CHECK (length(btrim("reason")) >= 5);

-- Grading versions, their bands, and corrections are only ever added.
REVOKE UPDATE, DELETE ON "grading_versions", "grade_bands", "exam_result_corrections" FROM "smsys_runtime";

CREATE FUNCTION "exam_record_is_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% cannot be changed or removed once recorded', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END $$;
CREATE TRIGGER "grading_versions_immutable" BEFORE UPDATE OR DELETE ON "grading_versions" FOR EACH ROW EXECUTE FUNCTION "exam_record_is_immutable"();
CREATE TRIGGER "grade_bands_immutable" BEFORE UPDATE OR DELETE ON "grade_bands" FOR EACH ROW EXECUTE FUNCTION "exam_record_is_immutable"();
CREATE TRIGGER "exam_result_corrections_immutable" BEFORE UPDATE OR DELETE ON "exam_result_corrections" FOR EACH ROW EXECUTE FUNCTION "exam_record_is_immutable"();

-- A grading version must be able to grade any score: its lowest band starts at zero (bands run up to the next one).
CREATE FUNCTION "grading_version_complete"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "grade_bands" b WHERE b."version_id" = NEW."id" AND b."min_score" = 0) THEN
    RAISE EXCEPTION 'a grading version needs a band that starts at 0' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER "grading_versions_complete" AFTER INSERT ON "grading_versions" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "grading_version_complete"();

-- An examination is configured while a draft; after that its structure is fixed and it cannot return to draft or be deleted.
CREATE FUNCTION "examination_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" <> 'DRAFT' THEN RAISE EXCEPTION 'only a draft examination can be deleted' USING ERRCODE = 'restrict_violation'; END IF;
    RETURN OLD;
  END IF;
  IF OLD."status" <> 'DRAFT' AND NEW."status" = 'DRAFT' THEN RAISE EXCEPTION 'an examination cannot return to draft' USING ERRCODE = 'restrict_violation'; END IF;
  IF OLD."status" <> 'DRAFT' AND (NEW."academic_year_id" <> OLD."academic_year_id" OR NEW."absent_policy" <> OLD."absent_policy"
      OR NEW."grading_system_id" IS DISTINCT FROM OLD."grading_system_id") THEN
    RAISE EXCEPTION 'the year, grading system and absence policy of an active examination are fixed' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "examinations_guard" BEFORE UPDATE OR DELETE ON "examinations" FOR EACH ROW EXECUTE FUNCTION "examination_guard"();

CREATE FUNCTION "exam_structure_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE exam uuid; current_status "exam_status";
BEGIN
  IF TG_TABLE_NAME = 'exam_component_subjects' THEN
    SELECT c."examination_id" INTO exam FROM "exam_components" c WHERE c."id" = CASE WHEN TG_OP = 'DELETE' THEN OLD."component_id" ELSE NEW."component_id" END;
  ELSE
    exam := CASE WHEN TG_OP = 'DELETE' THEN OLD."examination_id" ELSE NEW."examination_id" END;
  END IF;
  SELECT e."status" INTO current_status FROM "examinations" e WHERE e."id" = exam;
  IF current_status IS NOT NULL AND current_status <> 'DRAFT' THEN
    RAISE EXCEPTION 'the structure of an examination that has been activated cannot change' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "exam_components_structure" BEFORE INSERT OR UPDATE OR DELETE ON "exam_components" FOR EACH ROW EXECUTE FUNCTION "exam_structure_guard"();
CREATE TRIGGER "examination_units_structure" BEFORE INSERT OR UPDATE OR DELETE ON "examination_units" FOR EACH ROW EXECUTE FUNCTION "exam_structure_guard"();
CREATE TRIGGER "examination_subjects_structure" BEFORE INSERT OR UPDATE OR DELETE ON "examination_subjects" FOR EACH ROW EXECUTE FUNCTION "exam_structure_guard"();
CREATE TRIGGER "exam_component_subjects_structure" BEFORE INSERT OR UPDATE OR DELETE ON "exam_component_subjects" FOR EACH ROW EXECUTE FUNCTION "exam_structure_guard"();

-- Scores: never above the component's maximum, never before the examination is active, and a finalized result's
-- scores change only through a correction written in the same transaction.
CREATE FUNCTION "exam_score_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE limit_score numeric; exam_status "exam_status"; finalized uuid; subject uuid; exam uuid; enrolment uuid;
BEGIN
  IF TG_OP <> 'DELETE' THEN
    SELECT c."max_score" INTO limit_score FROM "exam_components" c WHERE c."id" = NEW."component_id";
    IF NEW."state" = 'ENTERED' AND NEW."score" > limit_score THEN
      RAISE EXCEPTION 'a score cannot be above the component maximum' USING ERRCODE = 'check_violation';
    END IF;
    IF TG_OP = 'INSERT' THEN
      SELECT e."status" INTO exam_status FROM "examinations" e WHERE e."id" = NEW."examination_id";
      IF exam_status = 'DRAFT' THEN RAISE EXCEPTION 'scores cannot be entered before the examination is active' USING ERRCODE = 'restrict_violation'; END IF;
    END IF;
  END IF;
  exam := CASE WHEN TG_OP = 'DELETE' THEN OLD."examination_id" ELSE NEW."examination_id" END;
  subject := CASE WHEN TG_OP = 'DELETE' THEN OLD."subject_id" ELSE NEW."subject_id" END;
  enrolment := CASE WHEN TG_OP = 'DELETE' THEN OLD."enrollment_id" ELSE NEW."enrollment_id" END;
  SELECT r."id" INTO finalized FROM "exam_results" r
    WHERE r."examination_id" = exam AND r."subject_id" = subject AND r."enrollment_id" = enrolment AND r."status" = 'FINALIZED';
  IF finalized IS NOT NULL THEN
    IF TG_OP <> 'UPDATE' THEN
      RAISE EXCEPTION 'scores of a finalized result cannot be added or removed' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW."state" IS DISTINCT FROM OLD."state" OR NEW."score" IS DISTINCT FROM OLD."score" THEN
      IF NOT EXISTS (
        SELECT 1 FROM "exam_result_corrections" c
        WHERE c."result_id" = finalized AND c."component_id" = OLD."component_id" AND c."corrected_at" = transaction_timestamp()::timestamptz(3)
          AND c."new_state" = NEW."state" AND c."new_score" IS NOT DISTINCT FROM NEW."score"
      ) THEN
        RAISE EXCEPTION 'a score of a finalized result changes only through a correction' USING ERRCODE = 'restrict_violation';
      END IF;
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "exam_scores_guard" BEFORE INSERT OR UPDATE OR DELETE ON "exam_scores" FOR EACH ROW EXECUTE FUNCTION "exam_score_guard"();

-- Any score change makes the result it feeds stale until it is calculated again.
CREATE FUNCTION "exam_score_stale"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE changed "exam_scores"%ROWTYPE;
BEGIN
  changed := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  UPDATE "exam_results" r SET "stale" = true
    WHERE r."examination_id" = changed."examination_id" AND r."subject_id" = changed."subject_id" AND r."enrollment_id" = changed."enrollment_id"
      AND r."status" <> 'FINALIZED' AND r."stale" = false;
  RETURN NULL;
END $$;
CREATE TRIGGER "exam_scores_stale" AFTER INSERT OR UPDATE OR DELETE ON "exam_scores" FOR EACH ROW EXECUTE FUNCTION "exam_score_stale"();

-- Results move forward one step at a time and never while stale; a finalized result is changed only by a correction.
CREATE FUNCTION "exam_result_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" NOT IN ('INCOMPLETE', 'CALCULATED') THEN
      RAISE EXCEPTION 'a result starts as incomplete or calculated' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" = 'FINALIZED' THEN RAISE EXCEPTION 'a finalized result cannot be deleted' USING ERRCODE = 'restrict_violation'; END IF;
    RETURN OLD;
  END IF;
  IF OLD."status" = 'FINALIZED' THEN
    IF NEW."status" <> 'FINALIZED' OR NEW."finalized_at" IS DISTINCT FROM OLD."finalized_at" OR NEW."finalized_by_user_id" IS DISTINCT FROM OLD."finalized_by_user_id"
       OR NEW."approved_at" IS DISTINCT FROM OLD."approved_at" OR NEW."approved_by_user_id" IS DISTINCT FROM OLD."approved_by_user_id"
       OR NEW."enrollment_id" <> OLD."enrollment_id" OR NEW."subject_id" <> OLD."subject_id" OR NEW."unit_id" <> OLD."unit_id" THEN
      RAISE EXCEPTION 'a finalized result changes only through a correction' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "exam_result_corrections" c WHERE c."result_id" = OLD."id" AND c."corrected_at" = transaction_timestamp()::timestamptz(3)) THEN
      RAISE EXCEPTION 'a finalized result changes only through a correction' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."status" <> OLD."status" THEN
    IF (NEW."status" = 'UNDER_REVIEW' AND OLD."status" <> 'CALCULATED')
       OR (NEW."status" = 'APPROVED' AND OLD."status" <> 'UNDER_REVIEW')
       OR (NEW."status" = 'FINALIZED' AND OLD."status" <> 'APPROVED') THEN
      RAISE EXCEPTION 'a result cannot move from % to %', OLD."status", NEW."status" USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW."status" IN ('UNDER_REVIEW', 'APPROVED', 'FINALIZED') AND NEW."stale" THEN
      RAISE EXCEPTION 'a result with changed scores must be calculated again first' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "exam_results_guard" BEFORE INSERT OR UPDATE OR DELETE ON "exam_results" FOR EACH ROW EXECUTE FUNCTION "exam_result_guard"();

-- ---------------------------------------------------------------------------
-- Existing schools: the permissions for administrators.
-- ---------------------------------------------------------------------------

INSERT INTO "school_role_permissions" ("school_id", "school_role_id", "permission")
SELECT role."school_id", role."id", p."permission"
FROM "school_roles" role
CROSS JOIN (VALUES
  ('school.exams.read'), ('school.exams.manage'), ('school.exams.grading.manage'), ('school.exams.scores.enter'),
  ('school.exams.results.review'), ('school.exams.results.approve'), ('school.exams.results.finalize'), ('school.exams.results.correct'),
  ('school.exams.history.read'), ('school.exams.reports.read'), ('school.exams.export'), ('school.exams.scope.all')
) AS p("permission")
WHERE role."key" = 'school_admin'
ON CONFLICT DO NOTHING;
