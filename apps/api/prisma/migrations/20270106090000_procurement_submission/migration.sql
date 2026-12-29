-- Procurement P1.3: what a request must also satisfy at the moment it is submitted. These stand beside the
-- guard from P1.1, which already requires a line, the active workflow, an active staff requester and somebody
-- else who may approve.

CREATE FUNCTION "procurement_request_submission_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "users" WHERE "id" = NEW."requester_user_id" AND "status" = 'ACTIVE') THEN
    RAISE EXCEPTION 'the requester''s account is not active' USING ERRCODE = 'check_violation';
  END IF;

  IF NEW."department_id" IS NOT NULL THEN
    -- Locked first, so that closing the department or leaving it waits for this, or is seen by it.
    PERFORM 1 FROM "staff_departments"
      WHERE "school_id" = NEW."school_id" AND "id" = NEW."department_id" AND "status" = 'ACTIVE' FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'the department is not active' USING ERRCODE = 'check_violation';
    END IF;
    PERFORM 1 FROM "staff_department_members"
      WHERE "school_id" = NEW."school_id" AND "department_id" = NEW."department_id" AND "staff_id" = NEW."requester_staff_id" FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'the requester does not belong to the department' USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  -- The same for the catalogue: hold the items and their categories, then look at them.
  PERFORM 1 FROM "procurement_items" i
    JOIN "procurement_request_lines" l ON l."school_id" = i."school_id" AND l."item_id" = i."id"
    WHERE l."school_id" = NEW."school_id" AND l."request_id" = NEW."id" FOR SHARE OF i;
  PERFORM 1 FROM "procurement_categories" c
    WHERE c."school_id" = NEW."school_id" AND c."id" IN (
      SELECT i."category_id" FROM "procurement_items" i
      JOIN "procurement_request_lines" l ON l."school_id" = i."school_id" AND l."item_id" = i."id"
      WHERE l."school_id" = NEW."school_id" AND l."request_id" = NEW."id")
    FOR SHARE;
  IF EXISTS (
    SELECT 1 FROM "procurement_request_lines" l
    JOIN "procurement_items" i ON i."school_id" = l."school_id" AND i."id" = l."item_id"
    LEFT JOIN "procurement_categories" c ON c."school_id" = i."school_id" AND c."id" = i."category_id"
    WHERE l."school_id" = NEW."school_id" AND l."request_id" = NEW."id"
      AND (i."status" <> 'ACTIVE' OR c."status" IS DISTINCT FROM 'ACTIVE')) THEN
    RAISE EXCEPTION 'a line names a catalogue item that is not available' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- Named to run after "procurement_requests_guard".
CREATE TRIGGER "procurement_requests_submission" BEFORE UPDATE ON "procurement_requests"
  FOR EACH ROW WHEN (OLD."status" = 'DRAFT' AND NEW."status" = 'SUBMITTED')
  EXECUTE FUNCTION "procurement_request_submission_guard"();
