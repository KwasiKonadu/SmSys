# Database development

PostgreSQL 18 and Prisma 7. All commands run from the repository root.

## Roles

| Role             | Used by                  | Can                                                   |
| ---------------- | ------------------------ | ----------------------------------------------------- |
| `postgres`       | Initialisation and administration only | Everything                              |
| `smsys_runtime`  | No login; holds grants   | Read and write application tables                     |
| `smsys_app`      | The API                  | What `smsys_runtime` grants                           |
| `smsys_migrator` | Migrations, Studio       | Owns the database and schema; `CREATEDB` locally      |
| `smsys_test`     | Database tests           | Create and drop test databases                        |

See [database conventions](../architecture/database.md#privileges).

## Environment variables

Each file has an `.example` beside it. The real files are ignored by Git. They
are separate so that each process only receives its own credentials.

| File                    | Read by        | Variables                                          |
| ----------------------- | -------------- | -------------------------------------------------- |
| `infrastructure/.env`   | Docker Compose | `POSTGRES_SUPERUSER_PASSWORD`, `APP_DB_PASSWORD`, `MIGRATOR_DB_PASSWORD`, `TEST_DB_PASSWORD`, `POSTGRES_DB`, `POSTGRES_PORT` |
| `apps/api/.env`         | API            | `PORT`, `DATABASE_URL` (`smsys_app`), and the web and session settings in [authentication](authentication.md#environment) |
| `apps/api/.env.migrate` | Prisma CLI     | `MIGRATION_DATABASE_URL` (`smsys_migrator`), optional `SHADOW_DATABASE_URL` |
| `apps/api/.env.test`    | Database tests | `TEST_DATABASE_URL` (`smsys_test`)                 |

There is no fallback from `MIGRATION_DATABASE_URL` to `DATABASE_URL`. Use
letters and digits in passwords; `openssl rand -hex 24` is suitable.

## Local database with Docker

```sh
pnpm db:up      # start and wait until healthy
pnpm db:down    # stop and remove the container; data is kept
pnpm db:roles   # (re)apply roles and passwords to the running cluster
```

The data lives in the `smsys_postgres_data` volume. Roles and the database are
created when the volume is first initialised. After changing a password in
`infrastructure/.env`, run `pnpm db:up`, then `pnpm db:roles`, and update the
matching connection string.

### Upgrading a database created before role separation

No data is removed. Back up first, create the environment files above (keep the
existing superuser and `smsys_app` passwords), then:

```sh
mkdir -p ~/SMsys-backups
docker exec smsys-postgres-1 pg_dump -U postgres -Fc --create smsys > ~/SMsys-backups/smsys.dump
pnpm db:up
pnpm db:roles
pnpm db:deploy
```

## Without Docker

Install PostgreSQL 18 (for example `brew install postgresql@18` and
`brew services start postgresql@18`), then, with `POSTGRES_USER` set to an
administrator:

```sh
POSTGRES_USER="$(whoami)" APP_DB_NAME=smsys APP_DB_PASSWORD=... \
  MIGRATOR_DB_PASSWORD=... TEST_DB_PASSWORD=... \
  sh infrastructure/postgres/init/01-setup-roles.sh
```

Set the port in the three connection strings (usually 5432).

## Prisma Client

The client is generated into `apps/api/src/generated/` and is not committed.
`pnpm install`, `dev:api`, `build` and `test:db` generate it. After editing the
schema, run:

```sh
pnpm db:generate
```

## Migrations

1. Edit `apps/api/prisma/schema.prisma`.
2. `pnpm db:migrate --name describe_change` creates and applies a migration.
3. `pnpm db:generate`
4. Review the SQL and commit it with the schema.

Never edit a migration that has been applied elsewhere, and do not use
`prisma db push` to manage the schema.

## Production deployment

Create the roles once, as an administrator. In production do not create
`smsys_test`, and remove `CREATEDB` from the migrator
(`ALTER ROLE smsys_migrator NOCREATEDB`); the script grants it for local use.
With `MIGRATION_DATABASE_URL` pointing at the target database, run this as a
release step, before starting the new version of the API:

```sh
pnpm db:deploy
```

It applies pending migrations only. The API never runs migrations on startup.
The Prisma CLI is a development dependency, so the release step needs a full
install. Back up the database before deploying a destructive change.

## Inspecting the database

```sh
pnpm db:studio
docker exec -it smsys-postgres-1 psql -U smsys_migrator -d smsys
```

## Database tests

```sh
pnpm db:up
pnpm test:db
```

`smsys_test` creates an empty `smsys_test_<random>` database (and an empty decoy
used to check that the application cannot drop databases), the migrator applies
every migration, the application under test connects as `smsys_app`, and both
databases are dropped. The test server is the one in `TEST_DATABASE_URL`; only
the logins are taken from the other connection strings. `smsys_test` cannot
connect to the development database.

Database tests are named `apps/api/test/*.db-spec.ts`.

## Version note

Stay on Prisma 7 until Prisma 8 has a stable release. Prisma may suggest
upgrading to `latest`, which at the time of writing is a release candidate.
