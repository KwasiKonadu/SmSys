-- CreateEnum
CREATE TYPE "account_token_purpose" AS ENUM ('PASSWORD_RESET', 'EMAIL_VERIFICATION');

-- CreateEnum
CREATE TYPE "admin_transfer_status" AS ENUM ('PENDING', 'ACCEPTED', 'DECLINED', 'CANCELLED', 'EXPIRED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "audit_event_type" ADD VALUE 'PASSWORD_RESET_REQUESTED';
ALTER TYPE "audit_event_type" ADD VALUE 'PASSWORD_RESET_COMPLETED';
ALTER TYPE "audit_event_type" ADD VALUE 'EMAIL_VERIFICATION_REQUESTED';
ALTER TYPE "audit_event_type" ADD VALUE 'EMAIL_VERIFIED';
ALTER TYPE "audit_event_type" ADD VALUE 'EMAIL_CHANGED';
ALTER TYPE "audit_event_type" ADD VALUE 'ADMIN_TRANSFER_INITIATED';
ALTER TYPE "audit_event_type" ADD VALUE 'ADMIN_TRANSFER_ACCEPTED';
ALTER TYPE "audit_event_type" ADD VALUE 'ADMIN_TRANSFER_DECLINED';
ALTER TYPE "audit_event_type" ADD VALUE 'ADMIN_TRANSFER_CANCELLED';
ALTER TYPE "audit_event_type" ADD VALUE 'ADMIN_TRANSFER_EXPIRED';
ALTER TYPE "audit_event_type" ADD VALUE 'DOCUMENT_DOWNLOADED';
ALTER TYPE "audit_event_type" ADD VALUE 'PLATFORM_ADMIN_BOOTSTRAPPED';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "session_revocation_reason" ADD VALUE 'PASSWORD_RESET';
ALTER TYPE "session_revocation_reason" ADD VALUE 'EMAIL_CHANGED';

-- AlterTable
ALTER TABLE "school_memberships" ADD COLUMN     "requires_verified_email" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "account_tokens" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "purpose" "account_token_purpose" NOT NULL,
    "email" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "consumed_at" TIMESTAMPTZ(3),
    "superseded_at" TIMESTAMPTZ(3),

    CONSTRAINT "account_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "primary_admin_transfers" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "from_user_id" UUID NOT NULL,
    "to_user_id" UUID NOT NULL,
    "to_membership_id" UUID NOT NULL,
    "initiated_by_user_id" UUID NOT NULL,
    "by_platform" BOOLEAN NOT NULL DEFAULT false,
    "keep_administrator_role" BOOLEAN NOT NULL,
    "status" "admin_transfer_status" NOT NULL DEFAULT 'PENDING',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "resolved_at" TIMESTAMPTZ(3),
    "resolved_by_user_id" UUID,

    CONSTRAINT "primary_admin_transfers_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "account_tokens_token_hash_key" ON "account_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "account_tokens_user_id_purpose_created_at_idx" ON "account_tokens"("user_id", "purpose", "created_at");

-- CreateIndex
CREATE INDEX "primary_admin_transfers_school_id_idx" ON "primary_admin_transfers"("school_id");

-- CreateIndex
CREATE INDEX "primary_admin_transfers_to_user_id_idx" ON "primary_admin_transfers"("to_user_id");

-- AddForeignKey
ALTER TABLE "account_tokens" ADD CONSTRAINT "account_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "primary_admin_transfers" ADD CONSTRAINT "primary_admin_transfers_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "primary_admin_transfers" ADD CONSTRAINT "primary_admin_transfers_school_id_to_membership_id_fkey" FOREIGN KEY ("school_id", "to_membership_id") REFERENCES "school_memberships"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "primary_admin_transfers" ADD CONSTRAINT "primary_admin_transfers_to_user_id_fkey" FOREIGN KEY ("to_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "primary_admin_transfers" ADD CONSTRAINT "primary_admin_transfers_initiated_by_user_id_fkey" FOREIGN KEY ("initiated_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Verification is enforced for memberships made from now on. People already working keep their access;
-- changing their email address later brings them under the rule too.
UPDATE "school_memberships" SET "requires_verified_email" = false;

-- A school has at most one transfer waiting.
CREATE UNIQUE INDEX "primary_admin_transfers_one_pending" ON "primary_admin_transfers"("school_id") WHERE "status" = 'PENDING';

-- Transfers are history: they are resolved, never deleted.
REVOKE DELETE ON TABLE "primary_admin_transfers" FROM smsys_runtime;
