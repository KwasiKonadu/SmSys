-- A request's history is read from the audit log, which holds every school's every change and only grows.
CREATE INDEX "audit_events_procurement_request_idx"
  ON "audit_events" ("school_id", ("metadata" ->> 'requestId'))
  WHERE "metadata" ->> 'requestId' IS NOT NULL;
