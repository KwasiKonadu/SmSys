-- Privileges of the application role. Requires the `smsys_runtime` role, created
-- by infrastructure/postgres/init/01-setup-roles.sh.
GRANT USAGE ON SCHEMA "public" TO smsys_runtime;

-- Name tables explicitly: `ALL TABLES` would include `_prisma_migrations`.
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "schools" TO smsys_runtime;

-- Applies to objects later created by the role running this migration.
-- Audit and financial tables must REVOKE what they should not allow.
ALTER DEFAULT PRIVILEGES IN SCHEMA "public"
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO smsys_runtime;
ALTER DEFAULT PRIVILEGES IN SCHEMA "public"
  GRANT USAGE, SELECT ON SEQUENCES TO smsys_runtime;
