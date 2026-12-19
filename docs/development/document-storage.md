# Document storage

Design: [school onboarding](../architecture/school-onboarding.md#documents).
Uploaded registration documents are kept in S3-compatible object storage. The
database holds metadata and a storage key, never the bytes.

## Local development

`pnpm db:up` also starts [RustFS](https://github.com/rustfs/rustfs), an
S3-compatible server, on `127.0.0.1:9000` (volume `smsys_storage_data`).

1. In `infrastructure/.env` set `STORAGE_ACCESS_KEY` and `STORAGE_SECRET_KEY`
   (letters and digits, e.g. `openssl rand -hex 24`).
2. In `apps/api/.env` set `STORAGE_ACCESS_KEY_ID` and
   `STORAGE_SECRET_ACCESS_KEY` to the same values, with the other `STORAGE_*`
   settings from `.env.example`.
3. `pnpm db:up`, then `pnpm storage:create-bucket` (safe to repeat).

The API refuses to start without the settings, and `/health/ready` reports
`storage: down` when the bucket cannot be reached.

## Settings (`apps/api/.env`)

| Variable | Purpose |
| --- | --- |
| `STORAGE_ENDPOINT` | Server address. Leave out for AWS S3. |
| `STORAGE_FORCE_PATH_STYLE` | `true` for most self-hosted servers. Default `false`. |
| `STORAGE_REGION` | Default `us-east-1`. |
| `STORAGE_BUCKET` | Must exist and must not allow public access. |
| `STORAGE_ACCESS_KEY_ID`, `STORAGE_SECRET_ACCESS_KEY` | In production use a key that can only read, write and delete objects in this bucket. |

## Moving documents that are still in PostgreSQL

Only needed for a database that held documents before this change. The upgrade
is two migrations:

1. `document_storage_references` adds `storage_key`, keeps the old `data`
   column, and changes nothing else.
2. `document_content_removed` drops `data`. It **stops without changing
   anything** while any document has no storage key.

If there are documents, apply the first, copy, then apply the second:

```sh
pnpm documents:migrate-storage    # copies, reads back and verifies each document
pnpm db:deploy
```

Each document is checked against its recorded size and SHA-256, written to
storage, read back and compared, and only then given its key. Nothing is
deleted by the tool; a failure leaves that document untouched and is reported
(non-zero exit); running it again continues where it stopped. If `db:deploy`
reports the second migration as failed because documents were still unmigrated,
run the tool, then `prisma migrate resolve --rolled-back
20261217101100_document_content_removed` and `pnpm db:deploy`.

A database with no documents (for example a fresh one) needs no step: both
migrations apply together.

## Changing provider

Implement `DocumentStorage` (`src/storage/document-storage.ts`: `put`, `get`,
`delete`, `check`; absent objects must reject with `StorageObjectNotFoundError`,
every other failure with `StorageUnavailableError`) and bind it in
`StorageModule`. Nothing else changes. `test/support/memory-storage.ts` is a
minimal example.

## Tests

`test/document-storage.db-spec.ts`: where bytes live, no location leaks, access
control on downloads, invalid uploads store nothing, missing and altered
objects, storage outages, the provider contract, and a provider swap.
`test/document-migration.db-spec.ts`: the move from PostgreSQL, on a scratch
database. Each `pnpm test:db` run uses its own bucket and removes it.
