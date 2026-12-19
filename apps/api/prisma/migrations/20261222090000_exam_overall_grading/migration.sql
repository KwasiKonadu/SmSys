-- AlterTable
ALTER TABLE "exam_result_corrections" ADD COLUMN     "new_overall_grade" TEXT,
ADD COLUMN     "new_overall_total" DECIMAL(7,2),
ADD COLUMN     "overall_grading_version_id" UUID,
ADD COLUMN     "previous_overall_grade" TEXT,
ADD COLUMN     "previous_overall_total" DECIMAL(7,2);

-- CreateTable
CREATE TABLE "exam_overall_results" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "examination_id" UUID NOT NULL,
    "academic_year_id" UUID NOT NULL,
    "enrollment_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "subject_count" INTEGER NOT NULL,
    "total" DECIMAL(7,2) NOT NULL,
    "grade_label" TEXT NOT NULL,
    "grade_description" TEXT,
    "grade_points" DECIMAL(5,2),
    "grade_remark" TEXT,
    "grading_version_id" UUID NOT NULL,
    "finalized_at" TIMESTAMPTZ(3) NOT NULL,
    "correction_count" INTEGER NOT NULL DEFAULT 0,
    "last_corrected_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "exam_overall_results_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "exam_overall_results_school_id_student_id_idx" ON "exam_overall_results"("school_id", "student_id");

-- CreateIndex
CREATE UNIQUE INDEX "exam_overall_results_examination_id_enrollment_id_key" ON "exam_overall_results"("examination_id", "enrollment_id");

-- AddForeignKey
ALTER TABLE "exam_overall_results" ADD CONSTRAINT "exam_overall_results_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_overall_results" ADD CONSTRAINT "exam_overall_results_school_id_examination_id_academic_yea_fkey" FOREIGN KEY ("school_id", "examination_id", "academic_year_id") REFERENCES "examinations"("school_id", "id", "academic_year_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_overall_results" ADD CONSTRAINT "exam_overall_results_school_id_enrollment_id_student_id_ac_fkey" FOREIGN KEY ("school_id", "enrollment_id", "student_id", "academic_year_id") REFERENCES "enrollments"("school_id", "id", "student_id", "academic_year_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_overall_results" ADD CONSTRAINT "exam_overall_results_school_id_unit_id_fkey" FOREIGN KEY ("school_id", "unit_id") REFERENCES "structure_units"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_overall_results" ADD CONSTRAINT "exam_overall_results_school_id_grading_version_id_fkey" FOREIGN KEY ("school_id", "grading_version_id") REFERENCES "grading_versions"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- Hand-written: integrity of the overall result and its grading snapshot.
--
-- An overall result is recorded when the last subject result of a student is finalized. It keeps the grading version
-- it was graded with. Results finalized before this migration have no row here: their overall grade is read only
-- from the grading version their subject results already record, and only when that version is the same for all of
-- them. No version is ever assumed for them.
-- ---------------------------------------------------------------------------

ALTER TABLE "exam_overall_results"
  ADD CONSTRAINT "exam_overall_results_total_check" CHECK ("total" >= 0 AND "total" <= 100),
  ADD CONSTRAINT "exam_overall_results_subjects_check" CHECK ("subject_count" > 0),
  ADD CONSTRAINT "exam_overall_results_label_check" CHECK (btrim("grade_label") <> '');

REVOKE DELETE ON "exam_overall_results" FROM "smsys_runtime";

CREATE FUNCTION "exam_overall_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'an overall result cannot be deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW."examination_id" <> OLD."examination_id" OR NEW."enrollment_id" <> OLD."enrollment_id" OR NEW."student_id" <> OLD."student_id"
     OR NEW."unit_id" <> OLD."unit_id" OR NEW."grading_version_id" <> OLD."grading_version_id" OR NEW."finalized_at" <> OLD."finalized_at"
     OR NEW."subject_count" <> OLD."subject_count" THEN
    RAISE EXCEPTION 'an overall result keeps its grading version and identity' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM "exam_result_corrections" c JOIN "exam_results" r ON r."school_id" = c."school_id" AND r."id" = c."result_id"
    WHERE r."examination_id" = OLD."examination_id" AND r."enrollment_id" = OLD."enrollment_id" AND c."corrected_at" = transaction_timestamp()::timestamptz(3)
  ) THEN
    RAISE EXCEPTION 'an overall result changes only through a correction' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "exam_overall_results_guard" BEFORE UPDATE OR DELETE ON "exam_overall_results" FOR EACH ROW EXECUTE FUNCTION "exam_overall_guard"();
