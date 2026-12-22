-- One account belongs to at most one school. The same address at two schools is two unrelated accounts.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "school_memberships" GROUP BY "user_id" HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'Some accounts belong to more than one school. Split them into one account per school before migrating.';
  END IF;
END $$;

ALTER TABLE "users" ADD COLUMN "school_id" UUID;

UPDATE "users" u SET "school_id" = m."school_id" FROM "school_memberships" m WHERE m."user_id" = u."id";

DROP INDEX "users_email_key";
CREATE INDEX "users_email_idx" ON "users"("email");
CREATE UNIQUE INDEX "users_school_id_email_key" ON "users"("school_id", "email");
-- Platform administrators and applicants have no school; among them an address is still unique.
CREATE UNIQUE INDEX "users_email_without_school_key" ON "users"("email") WHERE "school_id" IS NULL;
CREATE UNIQUE INDEX "users_id_school_id_key" ON "users"("id", "school_id");

ALTER TABLE "users" ADD CONSTRAINT "users_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A membership can only exist in the account's own school.
ALTER TABLE "school_memberships" DROP CONSTRAINT "school_memberships_user_id_fkey";
ALTER TABLE "school_memberships" ADD CONSTRAINT "school_memberships_user_id_school_id_fkey" FOREIGN KEY ("user_id", "school_id") REFERENCES "users"("id", "school_id") ON DELETE RESTRICT ON UPDATE CASCADE;
