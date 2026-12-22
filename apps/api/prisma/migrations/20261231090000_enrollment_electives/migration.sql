-- Which electives a student takes, per enrolment, so each year keeps its own choice.
CREATE TABLE "enrollment_electives" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "enrollment_id" UUID NOT NULL,
    "subject_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "enrollment_electives_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "enrollment_electives_enrollment_id_subject_id_key" ON "enrollment_electives"("enrollment_id", "subject_id");
CREATE INDEX "enrollment_electives_school_id_enrollment_id_idx" ON "enrollment_electives"("school_id", "enrollment_id");

ALTER TABLE "enrollment_electives" ADD CONSTRAINT "enrollment_electives_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "enrollment_electives" ADD CONSTRAINT "enrollment_electives_school_id_enrollment_id_fkey" FOREIGN KEY ("school_id", "enrollment_id") REFERENCES "enrollments"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "enrollment_electives" ADD CONSTRAINT "enrollment_electives_school_id_subject_id_fkey" FOREIGN KEY ("school_id", "subject_id") REFERENCES "subjects"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
