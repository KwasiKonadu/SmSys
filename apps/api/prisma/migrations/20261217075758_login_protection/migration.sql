/*
  Warnings:

  - You are about to drop the column `failed_login_count` on the `users` table. All the data in the column will be lost.
  - You are about to drop the column `locked_until` on the `users` table. All the data in the column will be lost.

*/
-- AlterEnum
ALTER TYPE "audit_event_type" ADD VALUE 'LOGIN_ATTEMPTS_SUPPRESSED';

-- AlterTable
ALTER TABLE "users" DROP COLUMN "failed_login_count",
DROP COLUMN "locked_until";

-- CreateTable
CREATE TABLE "login_failures" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "client_address" TEXT NOT NULL,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "login_failures_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "login_failures_user_id_client_address_occurred_at_idx" ON "login_failures"("user_id", "client_address", "occurred_at");

-- CreateIndex
CREATE INDEX "login_failures_user_id_occurred_at_idx" ON "login_failures"("user_id", "occurred_at");

-- CreateIndex
CREATE INDEX "login_failures_occurred_at_idx" ON "login_failures"("occurred_at");

-- AddForeignKey
ALTER TABLE "login_failures" ADD CONSTRAINT "login_failures_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Attempts are only ever inserted, counted and deleted. Tables created by the
-- migrator otherwise receive UPDATE through default privileges.
REVOKE UPDATE ON TABLE "login_failures" FROM smsys_runtime;
