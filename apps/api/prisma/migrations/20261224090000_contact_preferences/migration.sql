-- CreateEnum
CREATE TYPE "notification_contact_subject" AS ENUM ('PERSON', 'STAFF', 'ADDRESS');

-- CreateEnum
CREATE TYPE "notification_preference_source" AS ENUM ('ADMINISTRATOR', 'UNSUBSCRIBE_LINK', 'SMS_REPLY');

-- CreateTable
CREATE TABLE "notification_contact_preferences" (
    "id" UUID NOT NULL,
    "scope_key" TEXT NOT NULL,
    "school_id" UUID,
    "subject_type" "notification_contact_subject" NOT NULL,
    "subject_key" TEXT NOT NULL,
    "channel" "notification_channel" NOT NULL,
    "allowed" BOOLEAN NOT NULL,
    "source" "notification_preference_source" NOT NULL,
    "actor_user_id" UUID,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "notification_contact_preferences_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_contact_preference_changes" (
    "id" UUID NOT NULL,
    "school_id" UUID,
    "subject_type" "notification_contact_subject" NOT NULL,
    "subject_key" TEXT NOT NULL,
    "channel" "notification_channel" NOT NULL,
    "allowed" BOOLEAN NOT NULL,
    "source" "notification_preference_source" NOT NULL,
    "actor_user_id" UUID,
    "note" TEXT,
    "provider_message_id" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_contact_preference_changes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_unsubscribe_links" (
    "token_hash" TEXT NOT NULL,
    "school_id" UUID NOT NULL,
    "recipient_type" "notification_recipient_type" NOT NULL,
    "recipient_ref" UUID NOT NULL,
    "address_hash" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "notification_unsubscribe_links_pkey" PRIMARY KEY ("token_hash")
);

-- CreateIndex
CREATE UNIQUE INDEX "notification_contact_preferences_scope_key_subject_type_sub_key" ON "notification_contact_preferences"("scope_key", "subject_type", "subject_key", "channel");

-- CreateIndex
CREATE UNIQUE INDEX "notification_contact_preference_changes_provider_message_id_key" ON "notification_contact_preference_changes"("provider_message_id");

-- CreateIndex
CREATE INDEX "notification_contact_preference_changes_subject_type_subjec_idx" ON "notification_contact_preference_changes"("subject_type", "subject_key");

-- CreateIndex
CREATE INDEX "notification_unsubscribe_links_expires_at_idx" ON "notification_unsubscribe_links"("expires_at");

-- AddForeignKey
ALTER TABLE "notification_contact_preferences" ADD CONSTRAINT "notification_contact_preferences_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_contact_preference_changes" ADD CONSTRAINT "notification_contact_preference_changes_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_unsubscribe_links" ADD CONSTRAINT "notification_unsubscribe_links_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- Hand-written: integrity, runtime restrictions and administrator permissions.
-- ---------------------------------------------------------------------------

ALTER TABLE "notification_contact_preferences"
  ADD CONSTRAINT "contact_preferences_scope_check" CHECK ("scope_key" = COALESCE("school_id"::text, '*')),
  -- Only an address can be opted out everywhere.
  ADD CONSTRAINT "contact_preferences_global_check" CHECK ("school_id" IS NOT NULL OR "subject_type" = 'ADDRESS'),
  ADD CONSTRAINT "contact_preferences_channel_check" CHECK ("channel" IN ('EMAIL', 'SMS'));

-- A preference is changed, never removed; its history is never rewritten.
REVOKE DELETE ON "notification_contact_preferences" FROM "smsys_runtime";
REVOKE UPDATE, DELETE ON "notification_contact_preference_changes" FROM "smsys_runtime";
CREATE TRIGGER "notification_contact_preference_changes_immutable" BEFORE UPDATE OR DELETE ON "notification_contact_preference_changes" FOR EACH ROW EXECUTE FUNCTION "notification_record_is_immutable"();

INSERT INTO "school_role_permissions" ("school_id", "school_role_id", "permission")
SELECT "school_id", "id", 'school.notifications.preferences.manage' FROM "school_roles" WHERE "key" = 'school_admin'
ON CONFLICT DO NOTHING;
