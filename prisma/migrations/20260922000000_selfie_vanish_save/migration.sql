-- VANISH CLOCK: unsealed selfies now evaporate 24h after unsealing unless
-- either side saves them (savedAt stops the clock; savedBy = who pressed it).
-- Sealed stash stock never rots — the clock only runs on unsealed faces.
ALTER TABLE "Selfie" ADD COLUMN "savedAt" TIMESTAMP(3);
ALTER TABLE "Selfie" ADD COLUMN "savedBy" TEXT;

-- Grandfather every face already on the wire: the clock must not reach back
-- and delete photos unsealed before the rule existed. savedBy stays NULL to
-- mark these as migration-saved rather than someone's deliberate keep.
UPDATE "Selfie" SET "savedAt" = CURRENT_TIMESTAMP WHERE "unsealedAt" IS NOT NULL;
