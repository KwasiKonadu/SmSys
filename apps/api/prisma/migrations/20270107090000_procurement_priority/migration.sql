-- Procurement priorities are Normal, High and Urgent. "LOW" was never offered by the API.

-- A request is not quietly re-prioritised: should one exist, it is for a person to decide what it becomes.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "procurement_requests" WHERE "priority" = 'LOW') THEN
    RAISE EXCEPTION 'procurement requests with priority LOW exist; resolve them before applying this migration';
  END IF;
END $$;

-- PostgreSQL cannot drop a value from an enum, so the type is made again. Changing the column's type fires no
-- row triggers: no request is touched.
ALTER TYPE "procurement_priority" RENAME TO "procurement_priority_old";
CREATE TYPE "procurement_priority" AS ENUM ('NORMAL', 'HIGH', 'URGENT');
ALTER TABLE "procurement_requests" ALTER COLUMN "priority" DROP DEFAULT;
ALTER TABLE "procurement_requests" ALTER COLUMN "priority" TYPE "procurement_priority" USING "priority"::text::"procurement_priority";
ALTER TABLE "procurement_requests" ALTER COLUMN "priority" SET DEFAULT 'NORMAL';
DROP TYPE "procurement_priority_old";
