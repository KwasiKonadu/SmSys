-- CreateEnum
CREATE TYPE "notification_channel" AS ENUM ('IN_APP', 'EMAIL', 'SMS', 'PUSH');

-- CreateEnum
CREATE TYPE "notification_event_status" AS ENUM ('PENDING', 'PROCESSED', 'FAILED');

-- CreateEnum
CREATE TYPE "notification_delivery_status" AS ENUM ('PENDING', 'PROCESSING', 'SENT', 'DELIVERED', 'RETRY_SCHEDULED', 'FAILED', 'CANCELLED', 'SKIPPED');

-- CreateEnum
CREATE TYPE "notification_recipient_type" AS ENUM ('USER', 'GUARDIAN', 'STUDENT', 'STAFF');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "audit_event_type" ADD VALUE 'NOTIFICATION_CONFIGURATION_CHANGED';
ALTER TYPE "audit_event_type" ADD VALUE 'NOTIFICATION_TEMPLATE_CHANGED';
ALTER TYPE "audit_event_type" ADD VALUE 'NOTIFICATION_RULE_CHANGED';
ALTER TYPE "audit_event_type" ADD VALUE 'NOTIFICATION_PREFERENCE_CHANGED';
ALTER TYPE "audit_event_type" ADD VALUE 'NOTIFICATION_DELIVERY_RETRIED';
ALTER TYPE "audit_event_type" ADD VALUE 'PUSH_SUBSCRIPTION_CHANGED';

-- CreateTable
CREATE TABLE "notification_events" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "dedupe_key" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "actor_user_id" UUID,
    "status" "notification_event_status" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMPTZ(3),
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_rules" (
    "school_id" UUID NOT NULL,
    "event_type" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "channels" "notification_channel"[],
    "audiences" JSONB NOT NULL,
    "batch_minutes" INTEGER,
    "updated_by_user_id" UUID NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "notification_rules_pkey" PRIMARY KEY ("school_id","event_type")
);

-- CreateTable
CREATE TABLE "notification_recipient_groups" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "name_key" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_recipient_groups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_group_members" (
    "school_id" UUID NOT NULL,
    "group_id" UUID NOT NULL,
    "membership_id" UUID NOT NULL,

    CONSTRAINT "notification_group_members_pkey" PRIMARY KEY ("group_id","membership_id")
);

-- CreateTable
CREATE TABLE "notification_templates" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "event_type" TEXT NOT NULL,
    "channel" "notification_channel" NOT NULL,
    "name" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "notification_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_template_versions" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "template_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_template_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "event_type" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "recipient_type" "notification_recipient_type" NOT NULL,
    "recipient_ref_id" UUID NOT NULL,
    "recipient_user_id" UUID,
    "recipient_name" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "in_app" BOOLEAN NOT NULL DEFAULT false,
    "mandatory" BOOLEAN NOT NULL DEFAULT false,
    "read_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_deliveries" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "notification_id" UUID NOT NULL,
    "channel" "notification_channel" NOT NULL,
    "status" "notification_delivery_status" NOT NULL,
    "skip_reason" TEXT,
    "template_version_id" UUID,
    "subject" TEXT NOT NULL,
    "body" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3),
    "last_attempt_at" TIMESTAMPTZ(3),
    "claim_token" UUID,
    "lease_expires_at" TIMESTAMPTZ(3),
    "provider" TEXT,
    "provider_reference" TEXT,
    "sent_at" TIMESTAMPTZ(3),
    "delivered_at" TIMESTAMPTZ(3),
    "failure_category" TEXT,
    "failure_detail" TEXT,
    "destination_hint" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "notification_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_delivery_attempts" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "delivery_id" UUID NOT NULL,
    "attempt" INTEGER NOT NULL,
    "started_at" TIMESTAMPTZ(3) NOT NULL,
    "finished_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "outcome" TEXT NOT NULL,
    "failure_category" TEXT,
    "detail" TEXT,
    "provider_reference" TEXT,

    CONSTRAINT "notification_delivery_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_preferences" (
    "user_id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "category" TEXT NOT NULL,
    "channel" "notification_channel" NOT NULL,
    "enabled" BOOLEAN NOT NULL,

    CONSTRAINT "notification_preferences_pkey" PRIMARY KEY ("user_id","school_id","category","channel")
);

-- CreateTable
CREATE TABLE "push_subscriptions" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "endpoint_hash" TEXT NOT NULL,
    "secret" TEXT NOT NULL,
    "label" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(3),
    "revoke_reason" TEXT,

    CONSTRAINT "push_subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "notification_events_status_next_attempt_at_idx" ON "notification_events"("status", "next_attempt_at");

-- CreateIndex
CREATE UNIQUE INDEX "notification_events_school_id_id_key" ON "notification_events"("school_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "notification_events_school_id_dedupe_key_key" ON "notification_events"("school_id", "dedupe_key");

-- CreateIndex
CREATE UNIQUE INDEX "notification_recipient_groups_school_id_id_key" ON "notification_recipient_groups"("school_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "notification_recipient_groups_school_id_name_key_key" ON "notification_recipient_groups"("school_id", "name_key");

-- CreateIndex
CREATE UNIQUE INDEX "notification_templates_school_id_id_key" ON "notification_templates"("school_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "notification_templates_school_id_event_type_channel_key" ON "notification_templates"("school_id", "event_type", "channel");

-- CreateIndex
CREATE UNIQUE INDEX "notification_template_versions_school_id_id_key" ON "notification_template_versions"("school_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "notification_template_versions_template_id_version_key" ON "notification_template_versions"("template_id", "version");

-- CreateIndex
CREATE INDEX "notifications_recipient_user_id_in_app_created_at_idx" ON "notifications"("recipient_user_id", "in_app", "created_at");

-- CreateIndex
CREATE INDEX "notifications_school_id_created_at_idx" ON "notifications"("school_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "notifications_school_id_id_key" ON "notifications"("school_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "notifications_event_id_recipient_type_recipient_ref_id_key" ON "notifications"("event_id", "recipient_type", "recipient_ref_id");

-- CreateIndex
CREATE INDEX "notification_deliveries_status_next_attempt_at_idx" ON "notification_deliveries"("status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "notification_deliveries_school_id_created_at_idx" ON "notification_deliveries"("school_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "notification_deliveries_school_id_id_key" ON "notification_deliveries"("school_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "notification_deliveries_notification_id_channel_key" ON "notification_deliveries"("notification_id", "channel");

-- CreateIndex
CREATE INDEX "notification_delivery_attempts_school_id_delivery_id_idx" ON "notification_delivery_attempts"("school_id", "delivery_id");

-- CreateIndex
CREATE UNIQUE INDEX "push_subscriptions_endpoint_hash_key" ON "push_subscriptions"("endpoint_hash");

-- CreateIndex
CREATE INDEX "push_subscriptions_user_id_idx" ON "push_subscriptions"("user_id");

-- AddForeignKey
ALTER TABLE "notification_events" ADD CONSTRAINT "notification_events_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_rules" ADD CONSTRAINT "notification_rules_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_recipient_groups" ADD CONSTRAINT "notification_recipient_groups_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_group_members" ADD CONSTRAINT "notification_group_members_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_group_members" ADD CONSTRAINT "notification_group_members_school_id_group_id_fkey" FOREIGN KEY ("school_id", "group_id") REFERENCES "notification_recipient_groups"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_group_members" ADD CONSTRAINT "notification_group_members_school_id_membership_id_fkey" FOREIGN KEY ("school_id", "membership_id") REFERENCES "school_memberships"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_templates" ADD CONSTRAINT "notification_templates_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_template_versions" ADD CONSTRAINT "notification_template_versions_school_id_template_id_fkey" FOREIGN KEY ("school_id", "template_id") REFERENCES "notification_templates"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_school_id_event_id_fkey" FOREIGN KEY ("school_id", "event_id") REFERENCES "notification_events"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_recipient_user_id_fkey" FOREIGN KEY ("recipient_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_school_id_notification_id_fkey" FOREIGN KEY ("school_id", "notification_id") REFERENCES "notifications"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_school_id_template_version_id_fkey" FOREIGN KEY ("school_id", "template_version_id") REFERENCES "notification_template_versions"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_delivery_attempts" ADD CONSTRAINT "notification_delivery_attempts_school_id_delivery_id_fkey" FOREIGN KEY ("school_id", "delivery_id") REFERENCES "notification_deliveries"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- Hand-written: integrity, runtime restrictions and administrator permissions.
-- ---------------------------------------------------------------------------

ALTER TABLE "notification_rules" ADD CONSTRAINT "notification_rules_batch_check" CHECK ("batch_minutes" IS NULL OR "batch_minutes" BETWEEN 5 AND 1440);
ALTER TABLE "notification_recipient_groups" ADD CONSTRAINT "notification_groups_name_check" CHECK (btrim("name") <> '');
ALTER TABLE "notification_template_versions" ADD CONSTRAINT "notification_template_versions_body_check" CHECK (btrim("body") <> '');
ALTER TABLE "notification_deliveries"
  ADD CONSTRAINT "notification_deliveries_claim_check" CHECK (("status" = 'PROCESSING') = ("claim_token" IS NOT NULL AND "lease_expires_at" IS NOT NULL)),
  ADD CONSTRAINT "notification_deliveries_skip_check" CHECK (("status" = 'SKIPPED') = ("skip_reason" IS NOT NULL)),
  ADD CONSTRAINT "notification_deliveries_attempts_check" CHECK ("attempts" >= 0);

-- History is never rewritten: template versions and attempts are insert-only.
REVOKE UPDATE, DELETE ON "notification_template_versions", "notification_delivery_attempts" FROM "smsys_runtime";
REVOKE DELETE ON "notification_events", "notifications", "notification_deliveries" FROM "smsys_runtime";

CREATE FUNCTION "notification_record_is_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'notification history cannot be changed or removed' USING ERRCODE = 'restrict_violation';
END $$;
CREATE TRIGGER "notification_template_versions_immutable" BEFORE UPDATE OR DELETE ON "notification_template_versions" FOR EACH ROW EXECUTE FUNCTION "notification_record_is_immutable"();
CREATE TRIGGER "notification_delivery_attempts_immutable" BEFORE UPDATE OR DELETE ON "notification_delivery_attempts" FOR EACH ROW EXECUTE FUNCTION "notification_record_is_immutable"();

-- What a notification said and to whom never changes; only its read mark does.
CREATE FUNCTION "notification_content_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."title" <> OLD."title" OR NEW."body" <> OLD."body" OR NEW."school_id" <> OLD."school_id" OR NEW."event_id" <> OLD."event_id"
     OR NEW."recipient_ref_id" <> OLD."recipient_ref_id" OR NEW."recipient_user_id" IS DISTINCT FROM OLD."recipient_user_id" THEN
    RAISE EXCEPTION 'notification content cannot be changed' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "notifications_content_guard" BEFORE UPDATE ON "notifications" FOR EACH ROW EXECUTE FUNCTION "notification_content_guard"();

INSERT INTO "school_role_permissions" ("school_id", "school_role_id", "permission")
SELECT role."school_id", role."id", p."permission"
FROM "school_roles" role
CROSS JOIN (VALUES
  ('school.notifications.read'), ('school.notifications.config.manage'), ('school.notifications.templates.manage'),
  ('school.notifications.rules.manage'), ('school.notifications.history.read'), ('school.notifications.retry')
) AS p("permission")
WHERE role."key" = 'school_admin'
ON CONFLICT DO NOTHING;
