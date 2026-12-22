-- A school's kinds of examination ("End of term", "Mock"), each with the parts it is marked in.
CREATE TABLE "exam_types" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "name_key" TEXT NOT NULL,
    "absent_policy" "exam_absent_policy" NOT NULL DEFAULT 'INCOMPLETE',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "exam_types_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "exam_type_components" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "exam_type_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "max_score" DECIMAL(7,2) NOT NULL,
    "weight" DECIMAL(5,2) NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "exam_type_components_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "exam_types_school_id_id_key" ON "exam_types"("school_id", "id");
CREATE UNIQUE INDEX "exam_types_school_id_name_key_key" ON "exam_types"("school_id", "name_key");
CREATE INDEX "exam_type_components_school_id_exam_type_id_idx" ON "exam_type_components"("school_id", "exam_type_id");
ALTER TABLE "exam_types" ADD CONSTRAINT "exam_types_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "exam_type_components" ADD CONSTRAINT "exam_type_components_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "exam_type_components" ADD CONSTRAINT "exam_type_components_school_id_exam_type_id_fkey" FOREIGN KEY ("school_id", "exam_type_id") REFERENCES "exam_types"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "examinations" ADD COLUMN "exam_type_id" UUID;
ALTER TABLE "examinations" ADD CONSTRAINT "examinations_school_id_exam_type_id_fkey" FOREIGN KEY ("school_id", "exam_type_id") REFERENCES "exam_types"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
