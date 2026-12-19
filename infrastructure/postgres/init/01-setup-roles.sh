#!/bin/sh
# Creates the database roles and the development database. Idempotent.
# Runs automatically when a data volume is first created, and again on an
# existing cluster with `pnpm db:roles`. Never drops data.
# Run as a superuser. Table privileges for the application are granted by a
# Prisma migration, not here.
set -eu

: "${APP_DB_PASSWORD:?}" "${MIGRATOR_DB_PASSWORD:?}" "${TEST_DB_PASSWORD:?}" "${APP_DB_NAME:?}"

psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-postgres}" -d postgres \
  -v app_password="$APP_DB_PASSWORD" \
  -v migrator_password="$MIGRATOR_DB_PASSWORD" \
  -v test_password="$TEST_DB_PASSWORD" \
  -v app_db="$APP_DB_NAME" <<'SQL'
BEGIN;
SELECT format('CREATE ROLE %I', name)
FROM unnest(ARRAY['smsys_runtime', 'smsys_app', 'smsys_migrator', 'smsys_test']) AS name
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = name) \gexec

ALTER ROLE smsys_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
ALTER ROLE smsys_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS
  PASSWORD :'app_password';
-- CREATEDB is for Prisma's shadow database. Do not grant it in production.
ALTER ROLE smsys_migrator LOGIN NOSUPERUSER CREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS
  PASSWORD :'migrator_password';
ALTER ROLE smsys_test LOGIN NOSUPERUSER CREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS
  PASSWORD :'test_password';
GRANT smsys_runtime TO smsys_app;
COMMIT;

SELECT format('CREATE DATABASE %I OWNER smsys_migrator', :'app_db')
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = :'app_db') \gexec

\connect :"app_db"
BEGIN;
-- Upgrades clusters where smsys_app owned the database and its objects.
REASSIGN OWNED BY smsys_app TO smsys_migrator;
ALTER DATABASE :"app_db" OWNER TO smsys_migrator;
REVOKE CONNECT, TEMPORARY ON DATABASE :"app_db" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"app_db" TO smsys_runtime;
COMMIT;
SQL
