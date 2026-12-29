-- Procurement P1.2: an item may have a picture and records who made and last changed it, and nothing is put
-- into an inactive category.

ALTER TABLE "procurement_items"
  ADD COLUMN "image_storage_key" TEXT,
  ADD COLUMN "image_content_type" TEXT,
  ADD COLUMN "image_size_bytes" INTEGER,
  ADD COLUMN "image_sha256" TEXT,
  ADD COLUMN "image_updated_at" TIMESTAMPTZ(3),
  ADD COLUMN "created_by_user_id" UUID,
  ADD COLUMN "updated_by_user_id" UUID;

CREATE UNIQUE INDEX "procurement_items_image_storage_key_key" ON "procurement_items"("image_storage_key");

-- An image is recorded whole or not at all.
ALTER TABLE "procurement_items"
  ADD CONSTRAINT "procurement_items_image_check"
  CHECK (num_nonnulls("image_storage_key", "image_content_type", "image_size_bytes", "image_sha256", "image_updated_at") IN (0, 5));

CREATE FUNCTION "procurement_item_category_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  "category_status" "procurement_record_status";
BEGIN
  IF NEW."category_id" IS NULL OR (TG_OP = 'UPDATE' AND NEW."category_id" IS NOT DISTINCT FROM OLD."category_id") THEN
    RETURN NEW;
  END IF;
  -- Lock first, then look: this waits for a deactivation under way and sees its result.
  SELECT "status" INTO "category_status" FROM "procurement_categories"
    WHERE "school_id" = NEW."school_id" AND "id" = NEW."category_id" FOR SHARE;
  IF "category_status" = 'INACTIVE' THEN
    RAISE EXCEPTION 'an inactive category takes no new items' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "procurement_items_category" BEFORE INSERT OR UPDATE ON "procurement_items"
  FOR EACH ROW EXECUTE FUNCTION "procurement_item_category_guard"();
