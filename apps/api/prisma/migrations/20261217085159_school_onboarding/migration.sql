-- CreateEnum
CREATE TYPE "school_status" AS ENUM ('APPROVED', 'SETUP_IN_PROGRESS', 'OPERATIONAL', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "registration_status" AS ENUM ('DRAFT', 'SUBMITTED', 'IN_REVIEW', 'RETURNED', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "submission_outcome" AS ENUM ('PENDING', 'RETURNED', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "verification_status" AS ENUM ('UNVERIFIED', 'VERIFIED', 'REJECTED');

-- CreateEnum
CREATE TYPE "document_review_status" AS ENUM ('PENDING', 'ACCEPTED', 'REJECTED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "audit_event_type" ADD VALUE 'ACCOUNT_CREATED';
ALTER TYPE "audit_event_type" ADD VALUE 'REGISTRATION_CREATED';
ALTER TYPE "audit_event_type" ADD VALUE 'REGISTRATION_UPDATED';
ALTER TYPE "audit_event_type" ADD VALUE 'REGISTRATION_SUBMITTED';
ALTER TYPE "audit_event_type" ADD VALUE 'REGISTRATION_REVIEW_STARTED';
ALTER TYPE "audit_event_type" ADD VALUE 'REGISTRATION_IDENTIFIER_VERIFIED';
ALTER TYPE "audit_event_type" ADD VALUE 'REGISTRATION_RETURNED';
ALTER TYPE "audit_event_type" ADD VALUE 'REGISTRATION_APPROVED';
ALTER TYPE "audit_event_type" ADD VALUE 'REGISTRATION_REJECTED';
ALTER TYPE "audit_event_type" ADD VALUE 'DOCUMENT_UPLOADED';
ALTER TYPE "audit_event_type" ADD VALUE 'DOCUMENT_REVIEWED';
ALTER TYPE "audit_event_type" ADD VALUE 'DOCUMENT_REMOVED';
ALTER TYPE "audit_event_type" ADD VALUE 'PRIMARY_ADMIN_APPOINTED';
ALTER TYPE "audit_event_type" ADD VALUE 'PRIMARY_ADMIN_ACCEPTED';
ALTER TYPE "audit_event_type" ADD VALUE 'SCHOOL_STATUS_CHANGED';

-- AlterTable
ALTER TABLE "audit_events" ADD COLUMN     "registration_id" UUID,
ADD COLUMN     "school_id" UUID;

-- AlterTable
ALTER TABLE "schools" ADD COLUMN     "primary_administrator_user_id" UUID,
ADD COLUMN     "status" "school_status" NOT NULL DEFAULT 'APPROVED',
ADD COLUMN     "status_before_suspension" "school_status",
ADD COLUMN     "status_changed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "status_reason" TEXT;

-- CreateTable
CREATE TABLE "school_registrations" (
    "id" UUID NOT NULL,
    "status" "registration_status" NOT NULL DEFAULT 'DRAFT',
    "registrant_user_id" UUID,
    "created_by_user_id" UUID NOT NULL,
    "created_by_platform" BOOLEAN NOT NULL DEFAULT false,
    "name" TEXT,
    "name_key" TEXT,
    "school_type" TEXT,
    "ownership_type" TEXT,
    "country_code" TEXT NOT NULL DEFAULT 'GH',
    "year_established" INTEGER,
    "estimated_enrolment" INTEGER,
    "website" TEXT,
    "region" TEXT,
    "district" TEXT,
    "town" TEXT,
    "address_line" TEXT,
    "digital_address" TEXT,
    "school_email" TEXT,
    "school_phone" TEXT,
    "registrant_name" TEXT,
    "registrant_email" TEXT,
    "registrant_phone" TEXT,
    "registrant_role" TEXT,
    "admin_name" TEXT,
    "admin_email" TEXT,
    "admin_phone" TEXT,
    "no_identifier_reason" TEXT,
    "reviewer_user_id" UUID,
    "submitted_at" TIMESTAMPTZ(3),
    "decided_at" TIMESTAMPTZ(3),
    "decision_reason" TEXT,
    "live_key" TEXT,
    "school_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "school_registrations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "registration_identifiers" (
    "id" UUID NOT NULL,
    "registration_id" UUID NOT NULL,
    "scheme" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "value_key" TEXT NOT NULL,
    "live_key" TEXT,
    "status" "verification_status" NOT NULL DEFAULT 'UNVERIFIED',
    "verified_by_user_id" UUID,
    "verified_at" TIMESTAMPTZ(3),
    "note" TEXT,
    "released_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "registration_identifiers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "registration_documents" (
    "id" UUID NOT NULL,
    "registration_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "file_name" TEXT NOT NULL,
    "content_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "data" BYTEA NOT NULL,
    "uploaded_by_user_id" UUID NOT NULL,
    "uploaded_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "review_status" "document_review_status" NOT NULL DEFAULT 'PENDING',
    "reviewed_by_user_id" UUID,
    "reviewed_at" TIMESTAMPTZ(3),
    "review_note" TEXT,
    "removed_at" TIMESTAMPTZ(3),

    CONSTRAINT "registration_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "registration_submissions" (
    "id" UUID NOT NULL,
    "registration_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "submitted_by_user_id" UUID NOT NULL,
    "submitted_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "snapshot" JSONB NOT NULL,
    "outcome" "submission_outcome" NOT NULL DEFAULT 'PENDING',
    "decided_by_user_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "decision_reason" TEXT,

    CONSTRAINT "registration_submissions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "school_invitations" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "full_name" TEXT NOT NULL,
    "school_role_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "invited_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "accepted_at" TIMESTAMPTZ(3),
    "accepted_by_user_id" UUID,
    "revoked_at" TIMESTAMPTZ(3),

    CONSTRAINT "school_invitations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "school_registrations_live_key_key" ON "school_registrations"("live_key");

-- CreateIndex
CREATE UNIQUE INDEX "school_registrations_school_id_key" ON "school_registrations"("school_id");

-- CreateIndex
CREATE INDEX "school_registrations_status_submitted_at_idx" ON "school_registrations"("status", "submitted_at");

-- CreateIndex
CREATE INDEX "school_registrations_registrant_user_id_idx" ON "school_registrations"("registrant_user_id");

-- CreateIndex
CREATE INDEX "school_registrations_name_key_country_code_idx" ON "school_registrations"("name_key", "country_code");

-- CreateIndex
CREATE UNIQUE INDEX "registration_identifiers_live_key_key" ON "registration_identifiers"("live_key");

-- CreateIndex
CREATE UNIQUE INDEX "registration_identifiers_registration_id_scheme_key" ON "registration_identifiers"("registration_id", "scheme");

-- CreateIndex
CREATE INDEX "registration_documents_registration_id_uploaded_at_idx" ON "registration_documents"("registration_id", "uploaded_at");

-- CreateIndex
CREATE UNIQUE INDEX "registration_submissions_registration_id_number_key" ON "registration_submissions"("registration_id", "number");

-- CreateIndex
CREATE UNIQUE INDEX "school_invitations_token_hash_key" ON "school_invitations"("token_hash");

-- CreateIndex
CREATE INDEX "school_invitations_school_id_idx" ON "school_invitations"("school_id");

-- CreateIndex
CREATE INDEX "audit_events_registration_id_occurred_at_idx" ON "audit_events"("registration_id", "occurred_at");

-- CreateIndex
CREATE INDEX "audit_events_school_id_occurred_at_idx" ON "audit_events"("school_id", "occurred_at");

-- CreateIndex
CREATE INDEX "schools_status_idx" ON "schools"("status");

-- AddForeignKey
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_registration_id_fkey" FOREIGN KEY ("registration_id") REFERENCES "school_registrations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "school_registrations" ADD CONSTRAINT "school_registrations_registrant_user_id_fkey" FOREIGN KEY ("registrant_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "school_registrations" ADD CONSTRAINT "school_registrations_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "registration_identifiers" ADD CONSTRAINT "registration_identifiers_registration_id_fkey" FOREIGN KEY ("registration_id") REFERENCES "school_registrations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "registration_documents" ADD CONSTRAINT "registration_documents_registration_id_fkey" FOREIGN KEY ("registration_id") REFERENCES "school_registrations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "registration_submissions" ADD CONSTRAINT "registration_submissions_registration_id_fkey" FOREIGN KEY ("registration_id") REFERENCES "school_registrations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "school_invitations" ADD CONSTRAINT "school_invitations_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Country codes are upper-case ISO 3166-1 alpha-2, or duplicate detection breaks.
ALTER TABLE "school_registrations"
  ADD CONSTRAINT "school_registrations_country_code_check" CHECK ("country_code" ~ '^[A-Z]{2}$');
-- A stored document's recorded size always matches its bytes.
ALTER TABLE "registration_documents"
  ADD CONSTRAINT "registration_documents_size_check" CHECK ("size_bytes" > 0 AND "size_bytes" = octet_length("data"));
