-- Procurement approval follows permissions alone: any active member holding
-- school.procurement.requests.approve may approve a request at its current level
-- (requests.reject to reject it). Nobody is named at a level any more.

DROP TABLE "procurement_level_approvers";
DROP FUNCTION "procurement_approver_guard"();
DROP FUNCTION "procurement_eligible_approvers"(UUID, UUID, INTEGER, TEXT);

-- Who may act in a school. The one definition, used by the guards below and by
-- the services to come: an active member who can open the school, with an active
-- account, holding the permission through any of their roles.
CREATE FUNCTION "procurement_eligible_approvers"("p_school" UUID, "p_permission" TEXT)
RETURNS TABLE ("user_id" UUID) LANGUAGE sql STABLE AS $$
  SELECT m."user_id"
  FROM "school_memberships" m
  JOIN "users" u ON u."id" = m."user_id"
  WHERE m."school_id" = "p_school"
    AND m."status" = 'ACTIVE' AND u."status" = 'ACTIVE'
    AND (NOT m."requires_verified_email" OR u."email_verified_at" IS NOT NULL)
    AND EXISTS (
      SELECT 1 FROM "school_role_assignments" held
      JOIN "school_role_permissions" p ON p."school_id" = held."school_id" AND p."school_role_id" = held."school_role_id"
      WHERE held."school_id" = "p_school" AND held."membership_id" = m."id" AND p."permission" = "p_permission")
$$;

CREATE OR REPLACE FUNCTION "procurement_request_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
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
    IF NOT EXISTS (
      SELECT 1 FROM "procurement_eligible_approvers"(NEW."school_id", 'school.procurement.requests.approve') e
      WHERE e."user_id" <> NEW."requester_user_id") THEN
      RAISE EXCEPTION 'this request cannot be submitted: nobody other than the requester has permission to approve procurement requests in this school'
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

CREATE OR REPLACE FUNCTION "procurement_decision_check"() RETURNS trigger LANGUAGE plpgsql AS $$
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
    SELECT 1 FROM "procurement_eligible_approvers"(NEW."school_id",
      CASE NEW."decision" WHEN 'APPROVED' THEN 'school.procurement.requests.approve' ELSE 'school.procurement.requests.reject' END) e
    WHERE e."user_id" = NEW."decided_by_user_id") THEN
    RAISE EXCEPTION 'this person does not have permission to make this decision' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- A workflow is complete with levels numbered from 1.
CREATE OR REPLACE FUNCTION "procurement_version_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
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
    IF "levels" = 0 OR "levels" <> "last" THEN
      RAISE EXCEPTION 'a workflow needs levels numbered from 1' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
