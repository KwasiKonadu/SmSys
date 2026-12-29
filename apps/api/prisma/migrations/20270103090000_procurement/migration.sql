-- Procurement P1.1: catalogue, requests, approval workflow and decisions. No endpoints use them yet.

-- CreateEnum
CREATE TYPE "procurement_record_status" AS ENUM ('ACTIVE', 'INACTIVE');

-- CreateEnum
CREATE TYPE "procurement_request_status" AS ENUM ('DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "procurement_priority" AS ENUM ('LOW', 'NORMAL', 'HIGH', 'URGENT');

-- CreateEnum
CREATE TYPE "procurement_decision_kind" AS ENUM ('APPROVED', 'REJECTED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "audit_event_type" ADD VALUE 'PROCUREMENT_CATALOGUE_CHANGED';
ALTER TYPE "audit_event_type" ADD VALUE 'PROCUREMENT_WORKFLOW_CHANGED';
ALTER TYPE "audit_event_type" ADD VALUE 'PROCUREMENT_REQUEST_CHANGED';
ALTER TYPE "audit_event_type" ADD VALUE 'PROCUREMENT_REQUEST_SUBMITTED';
ALTER TYPE "audit_event_type" ADD VALUE 'PROCUREMENT_REQUEST_DECIDED';

-- CreateTable
CREATE TABLE "procurement_categories" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "name_key" TEXT NOT NULL,
    "status" "procurement_record_status" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "procurement_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "procurement_items" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "category_id" UUID,
    "name" TEXT NOT NULL,
    "name_key" TEXT NOT NULL,
    "description" TEXT,
    "unit" TEXT NOT NULL,
    "status" "procurement_record_status" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "procurement_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "procurement_request_counters" (
    "school_id" UUID NOT NULL,
    "last_number" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "procurement_request_counters_pkey" PRIMARY KEY ("school_id")
);

-- CreateTable
CREATE TABLE "procurement_requests" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "number" INTEGER NOT NULL DEFAULT 0,
    "requester_staff_id" UUID NOT NULL,
    "requester_user_id" UUID NOT NULL,
    "department_id" UUID,
    "needed_by" DATE,
    "priority" "procurement_priority" NOT NULL DEFAULT 'NORMAL',
    "reason" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "status" "procurement_request_status" NOT NULL DEFAULT 'DRAFT',
    "workflow_version_id" UUID,
    "current_level" INTEGER,
    "submitted_at" TIMESTAMPTZ(3),
    "decided_at" TIMESTAMPTZ(3),
    "cancelled_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "procurement_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "procurement_request_lines" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "item_id" UUID,
    "description" TEXT NOT NULL,
    "unit" TEXT NOT NULL,
    "quantity" DECIMAL(12,3) NOT NULL,
    "specifications" TEXT,
    "estimated_unit_cost" DECIMAL(14,2),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "procurement_request_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "procurement_workflow_versions" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT false,
    "activated_at" TIMESTAMPTZ(3),
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "procurement_workflow_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "procurement_workflow_levels" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "name" TEXT NOT NULL,

    CONSTRAINT "procurement_workflow_levels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "procurement_level_approvers" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "level_id" UUID NOT NULL,
    "membership_id" UUID,
    "school_role_id" UUID,

    CONSTRAINT "procurement_level_approvers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "procurement_decisions" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "level" INTEGER NOT NULL,
    "decision" "procurement_decision_kind" NOT NULL,
    "comment" TEXT,
    "decided_by_user_id" UUID NOT NULL,
    "decided_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "procurement_decisions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "procurement_categories_school_id_id_key" ON "procurement_categories"("school_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "procurement_categories_school_id_name_key_key" ON "procurement_categories"("school_id", "name_key");

-- CreateIndex
CREATE INDEX "procurement_items_school_id_category_id_idx" ON "procurement_items"("school_id", "category_id");

-- CreateIndex
CREATE UNIQUE INDEX "procurement_items_school_id_id_key" ON "procurement_items"("school_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "procurement_items_school_id_name_key_key" ON "procurement_items"("school_id", "name_key");

-- CreateIndex
CREATE INDEX "procurement_requests_school_id_status_idx" ON "procurement_requests"("school_id", "status");

-- CreateIndex
CREATE INDEX "procurement_requests_school_id_requester_user_id_idx" ON "procurement_requests"("school_id", "requester_user_id");

-- CreateIndex
CREATE INDEX "procurement_requests_school_id_requester_staff_id_idx" ON "procurement_requests"("school_id", "requester_staff_id");

-- CreateIndex
CREATE INDEX "procurement_requests_school_id_department_id_idx" ON "procurement_requests"("school_id", "department_id");

-- CreateIndex
CREATE UNIQUE INDEX "procurement_requests_school_id_id_key" ON "procurement_requests"("school_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "procurement_requests_school_id_number_key" ON "procurement_requests"("school_id", "number");

-- CreateIndex
CREATE INDEX "procurement_request_lines_school_id_request_id_idx" ON "procurement_request_lines"("school_id", "request_id");

-- CreateIndex
CREATE INDEX "procurement_request_lines_school_id_item_id_idx" ON "procurement_request_lines"("school_id", "item_id");

-- CreateIndex
CREATE UNIQUE INDEX "procurement_request_lines_school_id_id_key" ON "procurement_request_lines"("school_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "procurement_request_lines_request_id_position_key" ON "procurement_request_lines"("request_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "procurement_workflow_versions_school_id_id_key" ON "procurement_workflow_versions"("school_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "procurement_workflow_versions_school_id_version_key" ON "procurement_workflow_versions"("school_id", "version");

-- CreateIndex
CREATE INDEX "procurement_workflow_levels_school_id_version_id_idx" ON "procurement_workflow_levels"("school_id", "version_id");

-- CreateIndex
CREATE UNIQUE INDEX "procurement_workflow_levels_school_id_id_key" ON "procurement_workflow_levels"("school_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "procurement_workflow_levels_version_id_position_key" ON "procurement_workflow_levels"("version_id", "position");

-- CreateIndex
CREATE INDEX "procurement_level_approvers_school_id_level_id_idx" ON "procurement_level_approvers"("school_id", "level_id");

-- CreateIndex
CREATE INDEX "procurement_level_approvers_school_id_membership_id_idx" ON "procurement_level_approvers"("school_id", "membership_id");

-- CreateIndex
CREATE INDEX "procurement_level_approvers_school_id_school_role_id_idx" ON "procurement_level_approvers"("school_id", "school_role_id");

-- CreateIndex
CREATE UNIQUE INDEX "procurement_level_approvers_level_id_membership_id_key" ON "procurement_level_approvers"("level_id", "membership_id");

-- CreateIndex
CREATE UNIQUE INDEX "procurement_level_approvers_level_id_school_role_id_key" ON "procurement_level_approvers"("level_id", "school_role_id");

-- CreateIndex
CREATE INDEX "procurement_decisions_school_id_decided_by_user_id_idx" ON "procurement_decisions"("school_id", "decided_by_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "procurement_decisions_school_id_id_key" ON "procurement_decisions"("school_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "procurement_decisions_school_id_request_id_level_key" ON "procurement_decisions"("school_id", "request_id", "level");

-- AddForeignKey
ALTER TABLE "procurement_categories" ADD CONSTRAINT "procurement_categories_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "procurement_items" ADD CONSTRAINT "procurement_items_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "procurement_items" ADD CONSTRAINT "procurement_items_school_id_category_id_fkey" FOREIGN KEY ("school_id", "category_id") REFERENCES "procurement_categories"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "procurement_request_counters" ADD CONSTRAINT "procurement_request_counters_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "procurement_requests" ADD CONSTRAINT "procurement_requests_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "procurement_requests" ADD CONSTRAINT "procurement_requests_school_id_requester_staff_id_fkey" FOREIGN KEY ("school_id", "requester_staff_id") REFERENCES "staff"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "procurement_requests" ADD CONSTRAINT "procurement_requests_requester_user_id_school_id_fkey" FOREIGN KEY ("requester_user_id", "school_id") REFERENCES "school_memberships"("user_id", "school_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "procurement_requests" ADD CONSTRAINT "procurement_requests_school_id_department_id_fkey" FOREIGN KEY ("school_id", "department_id") REFERENCES "staff_departments"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "procurement_requests" ADD CONSTRAINT "procurement_requests_school_id_workflow_version_id_fkey" FOREIGN KEY ("school_id", "workflow_version_id") REFERENCES "procurement_workflow_versions"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "procurement_request_lines" ADD CONSTRAINT "procurement_request_lines_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "procurement_request_lines" ADD CONSTRAINT "procurement_request_lines_school_id_request_id_fkey" FOREIGN KEY ("school_id", "request_id") REFERENCES "procurement_requests"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "procurement_request_lines" ADD CONSTRAINT "procurement_request_lines_school_id_item_id_fkey" FOREIGN KEY ("school_id", "item_id") REFERENCES "procurement_items"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "procurement_workflow_versions" ADD CONSTRAINT "procurement_workflow_versions_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "procurement_workflow_levels" ADD CONSTRAINT "procurement_workflow_levels_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "procurement_workflow_levels" ADD CONSTRAINT "procurement_workflow_levels_school_id_version_id_fkey" FOREIGN KEY ("school_id", "version_id") REFERENCES "procurement_workflow_versions"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "procurement_level_approvers" ADD CONSTRAINT "procurement_level_approvers_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "procurement_level_approvers" ADD CONSTRAINT "procurement_level_approvers_school_id_level_id_fkey" FOREIGN KEY ("school_id", "level_id") REFERENCES "procurement_workflow_levels"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "procurement_level_approvers" ADD CONSTRAINT "procurement_level_approvers_school_id_membership_id_fkey" FOREIGN KEY ("school_id", "membership_id") REFERENCES "school_memberships"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "procurement_level_approvers" ADD CONSTRAINT "procurement_level_approvers_school_id_school_role_id_fkey" FOREIGN KEY ("school_id", "school_role_id") REFERENCES "school_roles"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "procurement_decisions" ADD CONSTRAINT "procurement_decisions_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "procurement_decisions" ADD CONSTRAINT "procurement_decisions_school_id_request_id_fkey" FOREIGN KEY ("school_id", "request_id") REFERENCES "procurement_requests"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "procurement_decisions" ADD CONSTRAINT "procurement_decisions_decided_by_user_id_school_id_fkey" FOREIGN KEY ("decided_by_user_id", "school_id") REFERENCES "school_memberships"("user_id", "school_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Value rules Prisma cannot express.
-- ---------------------------------------------------------------------------

ALTER TABLE "procurement_categories"
  ADD CONSTRAINT "procurement_categories_name_check" CHECK (btrim("name") <> '' AND btrim("name_key") <> '');
ALTER TABLE "procurement_items"
  ADD CONSTRAINT "procurement_items_text_check" CHECK (btrim("name") <> '' AND btrim("name_key") <> '' AND btrim("unit") <> '');
ALTER TABLE "procurement_request_counters"
  ADD CONSTRAINT "procurement_request_counters_check" CHECK ("last_number" >= 0);
ALTER TABLE "procurement_requests"
  ADD CONSTRAINT "procurement_requests_number_check" CHECK ("number" > 0),
  ADD CONSTRAINT "procurement_requests_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$'),
  ADD CONSTRAINT "procurement_requests_reason_check" CHECK (btrim("reason") <> ''),
  -- A request that was submitted keeps the workflow it was submitted under; a draft has none.
  ADD CONSTRAINT "procurement_requests_submission_check" CHECK (
    ("workflow_version_id" IS NULL) = ("submitted_at" IS NULL)
    AND ("current_level" IS NULL) = ("submitted_at" IS NULL)
    AND ("current_level" IS NULL OR "current_level" > 0)
    AND ("status" <> 'DRAFT' OR "submitted_at" IS NULL)
    AND ("status" NOT IN ('SUBMITTED', 'APPROVED', 'REJECTED') OR "submitted_at" IS NOT NULL)),
  ADD CONSTRAINT "procurement_requests_decided_check" CHECK (("status" IN ('APPROVED', 'REJECTED')) = ("decided_at" IS NOT NULL)),
  ADD CONSTRAINT "procurement_requests_cancelled_check" CHECK (("status" = 'CANCELLED') = ("cancelled_at" IS NOT NULL));
ALTER TABLE "procurement_request_lines"
  ADD CONSTRAINT "procurement_request_lines_text_check" CHECK (btrim("description") <> '' AND btrim("unit") <> ''),
  ADD CONSTRAINT "procurement_request_lines_quantity_check" CHECK ("quantity" > 0),
  ADD CONSTRAINT "procurement_request_lines_cost_check" CHECK ("estimated_unit_cost" >= 0),
  ADD CONSTRAINT "procurement_request_lines_position_check" CHECK ("position" > 0);
ALTER TABLE "procurement_workflow_versions"
  ADD CONSTRAINT "procurement_workflow_versions_version_check" CHECK ("version" > 0),
  ADD CONSTRAINT "procurement_workflow_versions_active_check" CHECK (NOT "is_active" OR "activated_at" IS NOT NULL);
ALTER TABLE "procurement_workflow_levels"
  ADD CONSTRAINT "procurement_workflow_levels_check" CHECK ("position" > 0 AND btrim("name") <> '');
ALTER TABLE "procurement_level_approvers"
  ADD CONSTRAINT "procurement_level_approvers_target_check" CHECK (num_nonnulls("membership_id", "school_role_id") = 1);
ALTER TABLE "procurement_decisions"
  ADD CONSTRAINT "procurement_decisions_level_check" CHECK ("level" > 0),
  ADD CONSTRAINT "procurement_decisions_comment_check" CHECK ("decision" <> 'REJECTED' OR btrim(COALESCE("comment", '')) <> '');

-- One workflow in force per school.
CREATE UNIQUE INDEX "procurement_workflow_versions_one_active"
  ON "procurement_workflow_versions" ("school_id") WHERE "is_active";

-- ---------------------------------------------------------------------------
-- Who may act. The one definition, used by the guards below and by the services
-- to come: named at the level (directly or through a role), an active member who
-- can open the school, an active account, and holding the permission.
-- ---------------------------------------------------------------------------

CREATE FUNCTION "procurement_eligible_approvers"("p_school" UUID, "p_version" UUID, "p_level" INTEGER, "p_permission" TEXT)
RETURNS TABLE ("user_id" UUID) LANGUAGE sql STABLE AS $$
  SELECT DISTINCT m."user_id"
  FROM "procurement_workflow_levels" l
  JOIN "procurement_level_approvers" a ON a."school_id" = l."school_id" AND a."level_id" = l."id"
  JOIN "school_memberships" m ON m."school_id" = l."school_id"
    AND (m."id" = a."membership_id" OR EXISTS (
      SELECT 1 FROM "school_role_assignments" ra
      WHERE ra."school_id" = l."school_id" AND ra."membership_id" = m."id" AND ra."school_role_id" = a."school_role_id"))
  JOIN "users" u ON u."id" = m."user_id"
  WHERE l."school_id" = "p_school" AND l."version_id" = "p_version" AND l."position" = "p_level"
    AND m."status" = 'ACTIVE' AND u."status" = 'ACTIVE'
    AND (NOT m."requires_verified_email" OR u."email_verified_at" IS NOT NULL)
    AND EXISTS (
      SELECT 1 FROM "school_role_assignments" held
      JOIN "school_role_permissions" p ON p."school_id" = held."school_id" AND p."school_role_id" = held."school_role_id"
      WHERE held."school_id" = "p_school" AND held."membership_id" = m."id" AND p."permission" = "p_permission")
$$;

-- ---------------------------------------------------------------------------
-- Requests: an active staff member raises their own, as a draft, with the next
-- number of their school; it then only moves forward.
-- ---------------------------------------------------------------------------

CREATE FUNCTION "procurement_requester_is_active_staff"("p_school" UUID, "p_staff" UUID, "p_user" UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM "staff" s
    JOIN "school_memberships" m ON m."school_id" = s."school_id" AND m."user_id" = s."user_id"
    WHERE s."school_id" = "p_school" AND s."id" = "p_staff" AND s."user_id" = "p_user"
      AND s."status" = 'ACTIVE' AND s."archived_at" IS NULL AND m."status" = 'ACTIVE')
$$;

CREATE FUNCTION "procurement_request_create"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."status" <> 'DRAFT' THEN
    RAISE EXCEPTION 'a procurement request starts as a draft' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT "procurement_requester_is_active_staff"(NEW."school_id", NEW."requester_staff_id", NEW."requester_user_id") THEN
    RAISE EXCEPTION 'the requester must be an active staff member raising their own request' USING ERRCODE = 'check_violation';
  END IF;
  -- The counter row is locked until the transaction ends, so numbers are neither repeated nor skipped.
  INSERT INTO "procurement_request_counters" AS c ("school_id", "last_number") VALUES (NEW."school_id", 1)
  ON CONFLICT ("school_id") DO UPDATE SET "last_number" = c."last_number" + 1
  RETURNING c."last_number" INTO NEW."number";
  RETURN NEW;
END $$;

CREATE TRIGGER "procurement_requests_create" BEFORE INSERT ON "procurement_requests"
  FOR EACH ROW EXECUTE FUNCTION "procurement_request_create"();

CREATE FUNCTION "procurement_request_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  "levels" INTEGER;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'procurement requests are cancelled, not deleted' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW."id", NEW."school_id", NEW."number", NEW."requester_staff_id", NEW."requester_user_id", NEW."created_at")
     IS DISTINCT FROM (OLD."id", OLD."school_id", OLD."number", OLD."requester_staff_id", OLD."requester_user_id", OLD."created_at") THEN
    RAISE EXCEPTION 'a request keeps its number and requester' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."status" IN ('APPROVED', 'REJECTED', 'CANCELLED') THEN
    RAISE EXCEPTION 'a closed request cannot be changed' USING ERRCODE = 'check_violation';
  END IF;

  IF OLD."status" = 'DRAFT' THEN
    IF NEW."status" IN ('DRAFT', 'CANCELLED') THEN
      RETURN NEW;
    END IF;
    IF NEW."status" <> 'SUBMITTED' OR NEW."current_level" IS DISTINCT FROM 1 THEN
      RAISE EXCEPTION 'a draft is submitted to the first approval level' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT "procurement_requester_is_active_staff"(NEW."school_id", NEW."requester_staff_id", NEW."requester_user_id") THEN
      RAISE EXCEPTION 'the requester must be an active staff member' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "procurement_request_lines" WHERE "school_id" = NEW."school_id" AND "request_id" = NEW."id") THEN
      RAISE EXCEPTION 'a request needs at least one line' USING ERRCODE = 'check_violation';
    END IF;
    -- Held so the workflow cannot be replaced while this request is pinned to it.
    PERFORM 1 FROM "procurement_workflow_versions"
      WHERE "school_id" = NEW."school_id" AND "id" = NEW."workflow_version_id" AND "is_active" FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'a request is submitted under the active approval workflow' USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (
      SELECT 1 FROM "procurement_workflow_levels" l
      WHERE l."school_id" = NEW."school_id" AND l."version_id" = NEW."workflow_version_id"
        AND NOT EXISTS (
          SELECT 1 FROM "procurement_eligible_approvers"(NEW."school_id", NEW."workflow_version_id", l."position", 'school.procurement.requests.approve') e
          WHERE e."user_id" <> NEW."requester_user_id")) THEN
      RAISE EXCEPTION 'every approval level needs an eligible approver other than the requester'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'procurement_requests_independent_approver';
    END IF;
    RETURN NEW;
  END IF;

  -- Submitted: the content is frozen and only its progress changes.
  IF (to_jsonb(NEW) - '{status,current_level,decided_at,cancelled_at,updated_at}'::text[])
     IS DISTINCT FROM (to_jsonb(OLD) - '{status,current_level,decided_at,cancelled_at,updated_at}'::text[]) THEN
    RAISE EXCEPTION 'a submitted request cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."status" = 'CANCELLED' AND NEW."current_level" = OLD."current_level" THEN
    RETURN NEW;
  END IF;
  IF NEW."status" = 'REJECTED' AND NEW."current_level" = OLD."current_level" AND EXISTS (
    SELECT 1 FROM "procurement_decisions" WHERE "school_id" = OLD."school_id" AND "request_id" = OLD."id"
      AND "level" = OLD."current_level" AND "decision" = 'REJECTED') THEN
    RETURN NEW;
  END IF;
  SELECT count(*) INTO "levels" FROM "procurement_workflow_levels"
    WHERE "school_id" = OLD."school_id" AND "version_id" = OLD."workflow_version_id";
  IF EXISTS (
    SELECT 1 FROM "procurement_decisions" WHERE "school_id" = OLD."school_id" AND "request_id" = OLD."id"
      AND "level" = OLD."current_level" AND "decision" = 'APPROVED')
    AND ((NEW."status" = 'SUBMITTED' AND NEW."current_level" = OLD."current_level" + 1 AND NEW."current_level" <= "levels")
      OR (NEW."status" = 'APPROVED' AND NEW."current_level" = OLD."current_level" AND OLD."current_level" = "levels")) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'a submitted request moves only as its decisions allow' USING ERRCODE = 'check_violation';
END $$;

CREATE TRIGGER "procurement_requests_guard" BEFORE UPDATE OR DELETE ON "procurement_requests"
  FOR EACH ROW EXECUTE FUNCTION "procurement_request_guard"();

-- Lines are written only while the request is a draft.
CREATE FUNCTION "procurement_line_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  "parent" UUID;
  "parent_status" "procurement_request_status";
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW."school_id", NEW."request_id") IS DISTINCT FROM (OLD."school_id", OLD."request_id") THEN
    RAISE EXCEPTION 'a line stays on its request' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN "parent" := OLD."request_id"; ELSE "parent" := NEW."request_id"; END IF;
  -- Lock first, then look: this waits for a submission under way and sees its result.
  SELECT "status" INTO "parent_status" FROM "procurement_requests" WHERE "id" = "parent" FOR SHARE;
  IF "parent_status" <> 'DRAFT' THEN
    RAISE EXCEPTION 'the lines of a submitted request cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "procurement_request_lines_guard" BEFORE INSERT OR UPDATE OR DELETE ON "procurement_request_lines"
  FOR EACH ROW EXECUTE FUNCTION "procurement_line_guard"();

-- ---------------------------------------------------------------------------
-- Decisions: by an eligible approver who is not the requester, at the level the
-- request has reached. Written once.
-- ---------------------------------------------------------------------------

CREATE FUNCTION "procurement_decision_check"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  "request" "procurement_requests"%ROWTYPE;
BEGIN
  -- Decisions and cancellation of one request take turns.
  SELECT * INTO "request" FROM "procurement_requests"
    WHERE "school_id" = NEW."school_id" AND "id" = NEW."request_id" FOR UPDATE;
  IF NOT FOUND OR "request"."status" <> 'SUBMITTED' THEN
    RAISE EXCEPTION 'only a submitted request can be decided' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."level" <> "request"."current_level" THEN
    RAISE EXCEPTION 'approval levels are decided in order' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."decided_by_user_id" = "request"."requester_user_id" THEN
    RAISE EXCEPTION 'nobody decides their own request' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM "procurement_eligible_approvers"(NEW."school_id", "request"."workflow_version_id", NEW."level",
      CASE NEW."decision" WHEN 'APPROVED' THEN 'school.procurement.requests.approve' ELSE 'school.procurement.requests.reject' END) e
    WHERE e."user_id" = NEW."decided_by_user_id") THEN
    RAISE EXCEPTION 'this person may not decide this approval level' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "procurement_decisions_check" BEFORE INSERT ON "procurement_decisions"
  FOR EACH ROW EXECUTE FUNCTION "procurement_decision_check"();

CREATE FUNCTION "procurement_record_is_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'procurement records cannot be changed or deleted (%)', TG_TABLE_NAME USING ERRCODE = 'check_violation';
END $$;

CREATE TRIGGER "procurement_decisions_immutable" BEFORE UPDATE OR DELETE ON "procurement_decisions"
  FOR EACH ROW EXECUTE FUNCTION "procurement_record_is_immutable"();
REVOKE UPDATE, DELETE ON TABLE "procurement_decisions" FROM smsys_runtime;

-- ---------------------------------------------------------------------------
-- Workflow versions: built while never activated, sealed from then on.
-- ---------------------------------------------------------------------------

CREATE FUNCTION "procurement_version_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  "levels" INTEGER;
  "last" INTEGER;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."activated_at" IS NOT NULL OR NEW."is_active" THEN
      RAISE EXCEPTION 'a workflow version is built before it is activated' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD."activated_at" IS NOT NULL THEN
      RAISE EXCEPTION 'an activated workflow version cannot be deleted' USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF (to_jsonb(NEW) - '{is_active,activated_at}'::text[]) IS DISTINCT FROM (to_jsonb(OLD) - '{is_active,activated_at}'::text[])
     OR (OLD."activated_at" IS NOT NULL AND NEW."activated_at" IS DISTINCT FROM OLD."activated_at") THEN
    RAISE EXCEPTION 'a workflow version cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."activated_at" IS NULL AND NEW."activated_at" IS NOT NULL THEN
    SELECT count(*), max("position") INTO "levels", "last" FROM "procurement_workflow_levels"
      WHERE "school_id" = NEW."school_id" AND "version_id" = NEW."id";
    IF "levels" = 0 OR "levels" <> "last" OR EXISTS (
      SELECT 1 FROM "procurement_workflow_levels" l WHERE l."school_id" = NEW."school_id" AND l."version_id" = NEW."id"
        AND NOT EXISTS (SELECT 1 FROM "procurement_level_approvers" a WHERE a."school_id" = l."school_id" AND a."level_id" = l."id")) THEN
      RAISE EXCEPTION 'a workflow needs levels numbered from 1, each with an approver' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "procurement_workflow_versions_guard" BEFORE INSERT OR UPDATE OR DELETE ON "procurement_workflow_versions"
  FOR EACH ROW EXECUTE FUNCTION "procurement_version_guard"();

CREATE FUNCTION "procurement_level_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  "versions" UUID[];
BEGIN
  IF TG_OP = 'INSERT' THEN "versions" := ARRAY[NEW."version_id"];
  ELSIF TG_OP = 'DELETE' THEN "versions" := ARRAY[OLD."version_id"];
  ELSE "versions" := ARRAY[OLD."version_id", NEW."version_id"];
  END IF;
  -- Lock first, then look: this waits for an activation under way and sees its result.
  PERFORM 1 FROM "procurement_workflow_versions" WHERE "id" = ANY("versions") FOR SHARE;
  IF EXISTS (SELECT 1 FROM "procurement_workflow_versions" WHERE "id" = ANY("versions") AND "activated_at" IS NOT NULL) THEN
    RAISE EXCEPTION 'the levels of an activated workflow cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "procurement_workflow_levels_guard" BEFORE INSERT OR UPDATE OR DELETE ON "procurement_workflow_levels"
  FOR EACH ROW EXECUTE FUNCTION "procurement_level_guard"();

CREATE FUNCTION "procurement_approver_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  "levels" UUID[];
  "versions" UUID[];
BEGIN
  IF TG_OP = 'INSERT' THEN "levels" := ARRAY[NEW."level_id"];
  ELSIF TG_OP = 'DELETE' THEN "levels" := ARRAY[OLD."level_id"];
  ELSE "levels" := ARRAY[OLD."level_id", NEW."level_id"];
  END IF;
  SELECT array_agg("version_id") INTO "versions" FROM "procurement_workflow_levels" WHERE "id" = ANY("levels");
  PERFORM 1 FROM "procurement_workflow_versions" WHERE "id" = ANY("versions") FOR SHARE;
  IF EXISTS (SELECT 1 FROM "procurement_workflow_versions" WHERE "id" = ANY("versions") AND "activated_at" IS NOT NULL) THEN
    RAISE EXCEPTION 'the approvers of an activated workflow cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "procurement_level_approvers_guard" BEFORE INSERT OR UPDATE OR DELETE ON "procurement_level_approvers"
  FOR EACH ROW EXECUTE FUNCTION "procurement_approver_guard"();

-- ---------------------------------------------------------------------------
-- Existing schools: their roles gain the permissions the standard roles now
-- have. The new Staff and Approver roles are created when first given to someone.
-- ---------------------------------------------------------------------------

INSERT INTO "school_role_permissions" ("school_id", "school_role_id", "permission")
SELECT role."school_id", role."id", grants."permission"
FROM "school_roles" role
JOIN (VALUES
  ('school_admin', 'school.procurement.requests.create'),
  ('school_admin', 'school.procurement.requests.read_own'),
  ('school_admin', 'school.procurement.requests.read'),
  ('school_admin', 'school.procurement.requests.review'),
  ('school_admin', 'school.procurement.requests.approve'),
  ('school_admin', 'school.procurement.requests.reject'),
  ('school_admin', 'school.procurement.catalogue.read'),
  ('school_admin', 'school.procurement.catalogue.manage'),
  ('school_admin', 'school.procurement.workflows.manage'),
  ('bursar', 'school.procurement.requests.create'),
  ('bursar', 'school.procurement.requests.read_own'),
  ('bursar', 'school.procurement.requests.read'),
  ('bursar', 'school.procurement.catalogue.read'),
  ('bursar', 'school.procurement.catalogue.manage'),
  ('teacher', 'school.procurement.requests.create'),
  ('teacher', 'school.procurement.requests.read_own'),
  ('teacher', 'school.procurement.catalogue.read'),
  ('registrar', 'school.procurement.requests.create'),
  ('registrar', 'school.procurement.requests.read_own'),
  ('registrar', 'school.procurement.catalogue.read')
) AS grants("role_key", "permission") ON grants."role_key" = role."key"
ON CONFLICT DO NOTHING;
