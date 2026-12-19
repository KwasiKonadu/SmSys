-- Stage 14: foundation integration and hardening.

-- The school's day on which a movement took effect, fixed when it is recorded, so that changing a school's time
-- zone later cannot move past class rosters.
ALTER TABLE "enrollment_transitions" ADD COLUMN "effective_on" DATE;

-- Existing rows were read by their UTC date; that is what is recorded for them.
UPDATE "enrollment_transitions" SET "effective_on" = ("performed_at" AT TIME ZONE 'UTC')::date;

CREATE FUNCTION "enrollment_transition_effective_on"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."effective_on" IS NULL THEN
    NEW."effective_on" := (NEW."performed_at" AT TIME ZONE COALESCE(
      (SELECT p."time_zone" FROM "school_profiles" p WHERE p."school_id" = NEW."school_id"), 'UTC'))::date;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "enrollment_transitions_effective_on" BEFORE INSERT ON "enrollment_transitions"
  FOR EACH ROW EXECUTE FUNCTION "enrollment_transition_effective_on"();

-- A payment may say which reversed payment it replaces. Payments stay immutable: the link is written with the
-- payment or not at all, and a reversed payment is replaced once.
ALTER TABLE "fee_payments" ADD COLUMN "replaces_payment_id" UUID;
ALTER TABLE "fee_payments" ADD CONSTRAINT "fee_payments_school_id_replaces_payment_id_fkey"
  FOREIGN KEY ("school_id", "replaces_payment_id") REFERENCES "fee_payments"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE UNIQUE INDEX "fee_payments_school_id_replaces_payment_id_key" ON "fee_payments"("school_id", "replaces_payment_id");

CREATE FUNCTION "fee_payment_replacement_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."replaces_payment_id" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "fee_payment_reversals" r WHERE r."school_id" = NEW."school_id" AND r."payment_id" = NEW."replaces_payment_id") THEN
    RAISE EXCEPTION 'only a reversed payment can be replaced' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "fee_payments_replacement" BEFORE INSERT ON "fee_payments"
  FOR EACH ROW EXECUTE FUNCTION "fee_payment_replacement_guard"();

-- People other than the primary administrator can be invited to a school.
ALTER TYPE "audit_event_type" ADD VALUE 'SCHOOL_MEMBERSHIP_CHANGED';

INSERT INTO "school_role_permissions" ("school_id", "school_role_id", "permission")
SELECT r."school_id", r."id", 'school.members.manage' FROM "school_roles" r
WHERE r."key" = 'school_admin'
ON CONFLICT DO NOTHING;
