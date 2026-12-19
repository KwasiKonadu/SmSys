# Database conventions

## Tenancy

`School` is the tenant root. The database is shared, and ownership is expressed
in the data.

- **School-owned** models have a required `schoolId` referencing `School`, with
  an index that starts with `schoolId`.
- **Platform-level** models have no `schoolId`. Do not use a nullable
  `schoolId` to mean "platform".
- Uniqueness within a school includes `schoolId`, for example
  `@@unique([schoolId, code])`.
- A reference between two school-owned records should include `schoolId` in the
  foreign key, so the database rejects links across schools. See
  `school_role_assignments`, and [identity and access](identity-and-access.md).
- `audit_events` is an append-only, platform-level log; the application role
  may only insert and read it.

These rules describe ownership. They do not enforce access: every query for
school-owned data must still be filtered by the caller's school, which belongs
to the authorization work of a later stage.

## Naming and types

- Models are singular PascalCase; tables are plural snake_case (`@@map`).
- Fields are camelCase; columns are snake_case (`@map`).
- Identifiers are UUIDv7 in `uuid` columns. Prisma generates them, so SQL that
  inserts directly must supply an `id`.
- Timestamps are `timestamptz(3)`. `updatedAt` is maintained by Prisma, not by
  the database.

## Relationships and deletion

- Every relationship has a foreign key and states `onDelete` explicitly.
- Default to `Restrict`, including references to `School`.
- Use `Cascade` only for records with no meaning or history of their own.
- Records that matter for audit or financial integrity are not hard-deleted:
  give them a status or archive timestamp suited to that entity.

Apply constraints according to each entity; not every table needs all of them.

## Access

All database access goes through `PrismaService`. Feature modules import
`PrismaModule` and query from their services, not their controllers.

## Privileges

The application role owns nothing and cannot change the schema.

- `smsys_runtime` has `USAGE` on `public` and `SELECT`, `INSERT`, `UPDATE`,
  `DELETE` on application tables, with `USAGE`, `SELECT` on sequences. It has
  nothing on `_prisma_migrations`.
- Tables that `smsys_migrator` creates receive these grants by default.
- A table that needs less must say so in the migration that creates it. For an
  append-only audit or ledger table:

  ```sql
  REVOKE UPDATE, DELETE ON TABLE "audit_events" FROM smsys_runtime;
  ```

  Prisma does not track grants, so this SQL has to be added to the generated
  migration by hand (`db:migrate --create-only`), and tested.
- A new schema needs its own `USAGE` and default privilege grants.
