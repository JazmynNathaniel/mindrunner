-- JAZ://JOURNAL — owner-only entries mirrored from a separate static page
-- (a markdown file in its own private repo). One-way mirror: the file is the
-- source of truth, these rows are a cache kept fresh by cron + a manual sync.
CREATE TABLE "JournalEntry" (
    "id" TEXT NOT NULL,
    "sourceKey" TEXT NOT NULL,
    "entryDate" TIMESTAMP(3) NOT NULL,
    "title" TEXT,
    "body" TEXT NOT NULL,
    "syncedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "JournalEntry_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "JournalEntry_sourceKey_key" ON "JournalEntry"("sourceKey");
CREATE INDEX "JournalEntry_entryDate_idx" ON "JournalEntry"("entryDate");

CREATE TABLE "JournalSyncState" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "lastSyncAt" TIMESTAMP(3),
    "lastError" TEXT,
    "entryCount" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "JournalSyncState_pkey" PRIMARY KEY ("id")
);
