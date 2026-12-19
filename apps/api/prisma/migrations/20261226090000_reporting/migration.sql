-- Looking at a sensitive report is recorded.
ALTER TYPE "audit_event_type" ADD VALUE 'REPORT_VIEWED';

-- Reporting adds two permissions of its own; the reports themselves need their module's permissions.
INSERT INTO "school_role_permissions" ("school_id", "school_role_id", "permission")
SELECT r."school_id", r."id", p.permission FROM "school_roles" r
CROSS JOIN (VALUES ('school.reports.export'), ('school.reports.operational.read')) AS p(permission)
WHERE r."key" = 'school_admin'
ON CONFLICT DO NOTHING;
