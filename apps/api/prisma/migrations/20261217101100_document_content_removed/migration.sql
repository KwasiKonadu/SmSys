-- Removes document bytes from PostgreSQL. Stops, changing nothing, while any
-- document has no object-storage reference: run `pnpm documents:migrate-storage`
-- (see docs/development/document-storage.md), then apply this migration again.

DO $$
DECLARE
  missing integer;
BEGIN
  SELECT count(*) INTO missing FROM "registration_documents" WHERE "storage_key" IS NULL;
  IF missing > 0 THEN
    RAISE EXCEPTION '% document(s) have no object-storage reference. Run "pnpm documents:migrate-storage" first, then "prisma migrate resolve --rolled-back 20261217101100_document_content_removed" and deploy again.', missing;
  END IF;
END $$;

ALTER TABLE "registration_documents" ALTER COLUMN "storage_key" SET NOT NULL;
ALTER TABLE "registration_documents" DROP COLUMN "data";
