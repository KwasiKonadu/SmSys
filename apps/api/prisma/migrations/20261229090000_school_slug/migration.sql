-- Each school gets a readable, unique address. The default only covers rows made without a name-based slug.
ALTER TABLE "schools" ADD COLUMN "slug" TEXT NOT NULL DEFAULT ('school-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12));

-- Existing schools are named after themselves; repeats are numbered in order of creation.
WITH named AS (
  SELECT id, created_at, trim(both '-' from substr(regexp_replace(regexp_replace(lower(name), '[''’]', '', 'g'), '[^a-z0-9]+', '-', 'g'), 1, 40)) AS base
  FROM "schools"
), numbered AS (
  SELECT id, base, row_number() OVER (PARTITION BY base ORDER BY created_at, id) AS n FROM named
)
UPDATE "schools" s SET "slug" = CASE WHEN n.n = 1 THEN n.base ELSE n.base || '-' || n.n END
FROM numbered n
WHERE n.id = s.id AND length(n.base) >= 2
  AND n.base NOT IN ('login', 'register', 'platform', 'api', 'account', 'notifications', 'registrations', 'schools', 'invitation', 'unsubscribe', 'forgot-password', 'reset-password', 'verify-email', 'health', 'public', 'admin', 'start', 'auth', 'onboarding', 'www');

CREATE UNIQUE INDEX "schools_slug_key" ON "schools"("slug");
ALTER TABLE "schools" ADD CONSTRAINT "schools_slug_check" CHECK ("slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length("slug") BETWEEN 2 AND 50);
