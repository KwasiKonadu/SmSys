-- Document contents move from PostgreSQL to object storage. This step prepares
-- for it and changes nothing that exists: `data` stays, but is no longer
-- required, so new rows can be written without bytes. Rows that already hold
-- bytes are copied to object storage by `pnpm documents:migrate-storage`,
-- which sets `storage_key` once the stored copy is verified.
-- The next migration removes `data` and refuses to run until that is done.

ALTER TABLE "registration_documents" ADD COLUMN "storage_key" TEXT;
ALTER TABLE "registration_documents" ALTER COLUMN "data" DROP NOT NULL;

-- The size is no longer checkable against the bytes in this table.
ALTER TABLE "registration_documents" DROP CONSTRAINT "registration_documents_size_check";
ALTER TABLE "registration_documents" ADD CONSTRAINT "registration_documents_size_check" CHECK (size_bytes > 0);

CREATE UNIQUE INDEX "registration_documents_storage_key_key" ON "registration_documents"("storage_key");
