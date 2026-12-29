-- Messages follow fixed rules, so the settings that chose events, recipients, wording and personal preferences go.
ALTER TABLE "notification_deliveries" DROP COLUMN "template_version_id";
DROP TABLE "notification_group_members";
DROP TABLE "notification_recipient_groups";
DROP TABLE "notification_rules";
DROP TABLE "notification_template_versions";
DROP TABLE "notification_templates";
DROP TABLE "notification_preferences";

DELETE FROM "school_role_permissions" WHERE "permission" IN (
  'school.notifications.config.manage', 'school.notifications.templates.manage',
  'school.notifications.rules.manage', 'school.notifications.preferences.manage'
);

-- A student's suspensions: current between its dates unless lifted.
CREATE TABLE "student_suspensions" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "starts_on" DATE NOT NULL,
    "ends_on" DATE,
    "lifted_at" TIMESTAMPTZ(3),
    "lifted_by_user_id" UUID,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "student_suspensions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "student_suspensions_dates_check" CHECK ("ends_on" IS NULL OR "ends_on" >= "starts_on"),
    CONSTRAINT "student_suspensions_reason_check" CHECK (btrim("reason") <> '')
);
CREATE UNIQUE INDEX "student_suspensions_school_id_id_key" ON "student_suspensions"("school_id", "id");
CREATE INDEX "student_suspensions_school_id_student_id_idx" ON "student_suspensions"("school_id", "student_id");
ALTER TABLE "student_suspensions" ADD CONSTRAINT "student_suspensions_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "student_suspensions" ADD CONSTRAINT "student_suspensions_school_id_student_id_fkey" FOREIGN KEY ("school_id", "student_id") REFERENCES "students"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
