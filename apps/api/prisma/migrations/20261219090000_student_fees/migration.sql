-- CreateEnum
CREATE TYPE "fee_status" AS ENUM ('ACTIVE', 'INACTIVE');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "audit_event_type" ADD VALUE 'FEE_CONFIGURATION_CHANGED';
ALTER TYPE "audit_event_type" ADD VALUE 'FEE_ASSIGNMENT_CHANGED';
ALTER TYPE "audit_event_type" ADD VALUE 'FEE_PAYMENT_RECORDED';
ALTER TYPE "audit_event_type" ADD VALUE 'FEE_RECEIPT_ISSUED';
ALTER TYPE "audit_event_type" ADD VALUE 'FEE_PAYMENT_REVERSED';
ALTER TYPE "audit_event_type" ADD VALUE 'FEE_EXPORTED';

-- CreateTable
CREATE TABLE "fee_configurations" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "academic_year_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "name_key" TEXT NOT NULL,
    "description" TEXT,
    "amount" DECIMAL(14,2) NOT NULL,
    "currency" TEXT NOT NULL,
    "status" "fee_status" NOT NULL DEFAULT 'ACTIVE',
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "fee_configurations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fee_configuration_units" (
    "school_id" UUID NOT NULL,
    "fee_configuration_id" UUID NOT NULL,
    "academic_year_id" UUID NOT NULL,
    "status" "fee_status" NOT NULL,
    "unit_id" UUID NOT NULL,

    CONSTRAINT "fee_configuration_units_pkey" PRIMARY KEY ("fee_configuration_id","unit_id")
);

-- CreateTable
CREATE TABLE "fee_payment_methods" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "name_key" TEXT NOT NULL,
    "status" "fee_status" NOT NULL DEFAULT 'ACTIVE',
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "fee_payment_methods_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fee_assignments" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "enrollment_id" UUID NOT NULL,
    "academic_year_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "fee_configuration_id" UUID,
    "academic_year_name" TEXT NOT NULL,
    "unit_name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "currency" TEXT NOT NULL,
    "assigned_on" DATE NOT NULL,
    "assigned_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "superseded_at" TIMESTAMPTZ(3),

    CONSTRAINT "fee_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fee_assignment_corrections" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "assignment_id" UUID NOT NULL,
    "replacement_id" UUID,
    "reason" TEXT NOT NULL,
    "corrected_by_user_id" UUID NOT NULL,
    "corrected_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fee_assignment_corrections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fee_payments" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "assignment_id" UUID NOT NULL,
    "enrollment_id" UUID NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "currency" TEXT NOT NULL,
    "paid_on" DATE NOT NULL,
    "method_id" UUID NOT NULL,
    "method_name" TEXT NOT NULL,
    "reference" TEXT,
    "reference_key" TEXT,
    "payer_name" TEXT,
    "notes" TEXT,
    "idempotency_key" TEXT,
    "recorded_by_user_id" UUID NOT NULL,
    "recorded_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fee_payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fee_payment_reversals" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "reversed_by_user_id" UUID NOT NULL,
    "reversed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fee_payment_reversals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fee_receipts" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "school_name" TEXT NOT NULL,
    "school_email" TEXT,
    "school_phone" TEXT,
    "school_address" TEXT,
    "student_name" TEXT NOT NULL,
    "admission_number" TEXT,
    "academic_year_name" TEXT NOT NULL,
    "unit_name" TEXT NOT NULL,
    "fee_description" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "currency" TEXT NOT NULL,
    "method_name" TEXT NOT NULL,
    "paid_on" DATE NOT NULL,
    "reference" TEXT,
    "payer_name" TEXT,
    "balance_after" DECIMAL(14,2) NOT NULL,
    "issued_by_user_id" UUID NOT NULL,
    "issued_by_name" TEXT NOT NULL,
    "issued_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fee_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fee_receipt_counters" (
    "school_id" UUID NOT NULL,
    "last_number" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "fee_receipt_counters_pkey" PRIMARY KEY ("school_id")
);

-- CreateIndex
CREATE INDEX "fee_configurations_school_id_academic_year_id_idx" ON "fee_configurations"("school_id", "academic_year_id");

-- CreateIndex
CREATE UNIQUE INDEX "fee_configurations_school_id_id_key" ON "fee_configurations"("school_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "fee_configurations_school_id_academic_year_id_name_key_key" ON "fee_configurations"("school_id", "academic_year_id", "name_key");

-- CreateIndex
CREATE UNIQUE INDEX "fee_configurations_school_id_id_academic_year_id_status_key" ON "fee_configurations"("school_id", "id", "academic_year_id", "status");

-- CreateIndex
CREATE INDEX "fee_configuration_units_school_id_unit_id_idx" ON "fee_configuration_units"("school_id", "unit_id");

-- CreateIndex
CREATE UNIQUE INDEX "fee_payment_methods_school_id_id_key" ON "fee_payment_methods"("school_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "fee_payment_methods_school_id_name_key_key" ON "fee_payment_methods"("school_id", "name_key");

-- CreateIndex
CREATE INDEX "fee_assignments_school_id_academic_year_id_idx" ON "fee_assignments"("school_id", "academic_year_id");

-- CreateIndex
CREATE INDEX "fee_assignments_school_id_student_id_idx" ON "fee_assignments"("school_id", "student_id");

-- CreateIndex
CREATE UNIQUE INDEX "fee_assignments_school_id_id_key" ON "fee_assignments"("school_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "fee_assignments_school_id_id_enrollment_id_key" ON "fee_assignments"("school_id", "id", "enrollment_id");

-- CreateIndex
CREATE UNIQUE INDEX "fee_assignment_corrections_school_id_assignment_id_key" ON "fee_assignment_corrections"("school_id", "assignment_id");

-- CreateIndex
CREATE UNIQUE INDEX "fee_assignment_corrections_school_id_replacement_id_key" ON "fee_assignment_corrections"("school_id", "replacement_id");

-- CreateIndex
CREATE INDEX "fee_payments_school_id_method_id_reference_key_idx" ON "fee_payments"("school_id", "method_id", "reference_key");

-- CreateIndex
CREATE INDEX "fee_payments_school_id_assignment_id_idx" ON "fee_payments"("school_id", "assignment_id");

-- CreateIndex
CREATE INDEX "fee_payments_school_id_paid_on_idx" ON "fee_payments"("school_id", "paid_on");

-- CreateIndex
CREATE UNIQUE INDEX "fee_payments_school_id_id_key" ON "fee_payments"("school_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "fee_payments_school_id_idempotency_key_key" ON "fee_payments"("school_id", "idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "fee_payment_reversals_school_id_payment_id_key" ON "fee_payment_reversals"("school_id", "payment_id");

-- CreateIndex
CREATE UNIQUE INDEX "fee_payment_reversals_school_id_id_key" ON "fee_payment_reversals"("school_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "fee_receipts_school_id_id_key" ON "fee_receipts"("school_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "fee_receipts_school_id_payment_id_key" ON "fee_receipts"("school_id", "payment_id");

-- CreateIndex
CREATE UNIQUE INDEX "fee_receipts_school_id_number_key" ON "fee_receipts"("school_id", "number");

-- CreateIndex
CREATE UNIQUE INDEX "enrollments_school_id_id_student_id_academic_year_id_key" ON "enrollments"("school_id", "id", "student_id", "academic_year_id");

-- AddForeignKey
ALTER TABLE "fee_configurations" ADD CONSTRAINT "fee_configurations_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_configurations" ADD CONSTRAINT "fee_configurations_school_id_academic_year_id_fkey" FOREIGN KEY ("school_id", "academic_year_id") REFERENCES "academic_years"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_configuration_units" ADD CONSTRAINT "fee_configuration_units_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_configuration_units" ADD CONSTRAINT "fee_configuration_units_school_id_fee_configuration_id_aca_fkey" FOREIGN KEY ("school_id", "fee_configuration_id", "academic_year_id", "status") REFERENCES "fee_configurations"("school_id", "id", "academic_year_id", "status") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_configuration_units" ADD CONSTRAINT "fee_configuration_units_school_id_unit_id_fkey" FOREIGN KEY ("school_id", "unit_id") REFERENCES "structure_units"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_payment_methods" ADD CONSTRAINT "fee_payment_methods_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_assignments" ADD CONSTRAINT "fee_assignments_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_assignments" ADD CONSTRAINT "fee_assignments_school_id_enrollment_id_student_id_academi_fkey" FOREIGN KEY ("school_id", "enrollment_id", "student_id", "academic_year_id") REFERENCES "enrollments"("school_id", "id", "student_id", "academic_year_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_assignments" ADD CONSTRAINT "fee_assignments_school_id_student_id_fkey" FOREIGN KEY ("school_id", "student_id") REFERENCES "students"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_assignments" ADD CONSTRAINT "fee_assignments_school_id_unit_id_fkey" FOREIGN KEY ("school_id", "unit_id") REFERENCES "structure_units"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_assignments" ADD CONSTRAINT "fee_assignments_school_id_fee_configuration_id_fkey" FOREIGN KEY ("school_id", "fee_configuration_id") REFERENCES "fee_configurations"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_assignment_corrections" ADD CONSTRAINT "fee_assignment_corrections_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_assignment_corrections" ADD CONSTRAINT "fee_assignment_corrections_school_id_assignment_id_fkey" FOREIGN KEY ("school_id", "assignment_id") REFERENCES "fee_assignments"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_assignment_corrections" ADD CONSTRAINT "fee_assignment_corrections_school_id_replacement_id_fkey" FOREIGN KEY ("school_id", "replacement_id") REFERENCES "fee_assignments"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_payments" ADD CONSTRAINT "fee_payments_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_payments" ADD CONSTRAINT "fee_payments_school_id_assignment_id_enrollment_id_fkey" FOREIGN KEY ("school_id", "assignment_id", "enrollment_id") REFERENCES "fee_assignments"("school_id", "id", "enrollment_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_payments" ADD CONSTRAINT "fee_payments_school_id_method_id_fkey" FOREIGN KEY ("school_id", "method_id") REFERENCES "fee_payment_methods"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_payments" ADD CONSTRAINT "fee_payments_recorded_by_user_id_fkey" FOREIGN KEY ("recorded_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_payment_reversals" ADD CONSTRAINT "fee_payment_reversals_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_payment_reversals" ADD CONSTRAINT "fee_payment_reversals_school_id_payment_id_fkey" FOREIGN KEY ("school_id", "payment_id") REFERENCES "fee_payments"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_payment_reversals" ADD CONSTRAINT "fee_payment_reversals_reversed_by_user_id_fkey" FOREIGN KEY ("reversed_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_receipts" ADD CONSTRAINT "fee_receipts_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_receipts" ADD CONSTRAINT "fee_receipts_school_id_payment_id_fkey" FOREIGN KEY ("school_id", "payment_id") REFERENCES "fee_payments"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_receipt_counters" ADD CONSTRAINT "fee_receipt_counters_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- Money rules the schema cannot say on its own.
-- ---------------------------------------------------------------------------

ALTER TABLE "fee_configurations"
  ADD CONSTRAINT "fee_configurations_amount_check" CHECK ("amount" > 0),
  ADD CONSTRAINT "fee_configurations_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$'),
  ADD CONSTRAINT "fee_configurations_name_check" CHECK (btrim("name") <> '');

-- A class is in at most one active fee group per year, so the amount owed is never ambiguous.
CREATE UNIQUE INDEX "fee_configuration_units_one_active_key"
  ON "fee_configuration_units" ("school_id", "academic_year_id", "unit_id") WHERE "status" = 'ACTIVE';

ALTER TABLE "fee_assignments"
  ADD CONSTRAINT "fee_assignments_amount_check" CHECK ("amount" > 0),
  ADD CONSTRAINT "fee_assignments_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$');

-- One current fee per enrolment. A corrected assignment is superseded and stays as history.
CREATE UNIQUE INDEX "fee_assignments_one_current_key"
  ON "fee_assignments" ("school_id", "enrollment_id") WHERE "superseded_at" IS NULL;

ALTER TABLE "fee_assignment_corrections"
  ADD CONSTRAINT "fee_assignment_corrections_reason_check" CHECK (btrim("reason") <> ''),
  ADD CONSTRAINT "fee_assignment_corrections_self_check" CHECK ("replacement_id" IS NULL OR "replacement_id" <> "assignment_id");

ALTER TABLE "fee_payments"
  ADD CONSTRAINT "fee_payments_amount_check" CHECK ("amount" > 0),
  ADD CONSTRAINT "fee_payments_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$'),
  ADD CONSTRAINT "fee_payments_reference_check" CHECK (("reference" IS NULL) = ("reference_key" IS NULL));

ALTER TABLE "fee_payment_reversals"
  ADD CONSTRAINT "fee_payment_reversals_reason_check" CHECK (btrim("reason") <> '');

ALTER TABLE "fee_receipts"
  ADD CONSTRAINT "fee_receipts_amount_check" CHECK ("amount" > 0 AND "balance_after" >= 0),
  ADD CONSTRAINT "fee_receipts_sequence_check" CHECK ("sequence" > 0);

ALTER TABLE "fee_receipt_counters"
  ADD CONSTRAINT "fee_receipt_counters_check" CHECK ("last_number" >= 0);

-- ---------------------------------------------------------------------------
-- Financial records cannot be edited or deleted by the application. A payment
-- is reversed, a fee is corrected: both add rows. The only update allowed is
-- the one that marks an assignment as superseded by a correction.
-- ---------------------------------------------------------------------------

REVOKE UPDATE, DELETE ON TABLE "fee_payments", "fee_payment_reversals", "fee_receipts", "fee_assignment_corrections" FROM smsys_runtime;
REVOKE UPDATE, DELETE ON TABLE "fee_assignments" FROM smsys_runtime;
GRANT UPDATE ("superseded_at") ON TABLE "fee_assignments" TO smsys_runtime;

-- Defence in depth for anyone who does hold update rights: these rows never change.
CREATE FUNCTION "fee_record_is_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'financial records cannot be changed or deleted (%)', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END $$;

CREATE TRIGGER "fee_payments_immutable" BEFORE UPDATE OR DELETE ON "fee_payments"
  FOR EACH ROW EXECUTE FUNCTION "fee_record_is_immutable"();
CREATE TRIGGER "fee_payment_reversals_immutable" BEFORE UPDATE OR DELETE ON "fee_payment_reversals"
  FOR EACH ROW EXECUTE FUNCTION "fee_record_is_immutable"();
CREATE TRIGGER "fee_receipts_immutable" BEFORE UPDATE OR DELETE ON "fee_receipts"
  FOR EACH ROW EXECUTE FUNCTION "fee_record_is_immutable"();
CREATE TRIGGER "fee_assignment_corrections_immutable" BEFORE UPDATE OR DELETE ON "fee_assignment_corrections"
  FOR EACH ROW EXECUTE FUNCTION "fee_record_is_immutable"();

-- An assignment may only gain its superseded mark, once.
CREATE FUNCTION "fee_assignment_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'fee assignments cannot be deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD."superseded_at" IS NOT NULL
     OR (to_jsonb(NEW) - 'superseded_at') IS DISTINCT FROM (to_jsonb(OLD) - 'superseded_at') THEN
    RAISE EXCEPTION 'fee assignments cannot be changed' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "fee_assignments_guard" BEFORE UPDATE OR DELETE ON "fee_assignments"
  FOR EACH ROW EXECUTE FUNCTION "fee_assignment_guard"();

-- ---------------------------------------------------------------------------
-- Existing schools: default payment methods, and the permissions for administrators.
-- ---------------------------------------------------------------------------

INSERT INTO "fee_payment_methods" ("id", "school_id", "name", "name_key", "sort_order", "updated_at")
SELECT gen_random_uuid(), s."id", m."name", lower(m."name"), m."sort_order", CURRENT_TIMESTAMP
FROM "schools" s
CROSS JOIN (VALUES ('Cash', 1), ('Bank transfer', 2), ('Mobile money', 3), ('Other', 4)) AS m("name", "sort_order")
ON CONFLICT DO NOTHING;

INSERT INTO "school_role_permissions" ("school_id", "school_role_id", "permission")
SELECT role."school_id", role."id", p."permission"
FROM "school_roles" role
CROSS JOIN (VALUES
  ('school.fees.configurations.read'), ('school.fees.configurations.manage'),
  ('school.fees.assignments.read'), ('school.fees.assignments.manage'),
  ('school.fees.payments.read'), ('school.fees.payments.record'), ('school.fees.payments.reverse'),
  ('school.fees.receipts.read'), ('school.fees.reports.read'), ('school.fees.export'), ('school.fees.history.read')
) AS p("permission")
WHERE role."key" = 'school_admin'
ON CONFLICT DO NOTHING;
