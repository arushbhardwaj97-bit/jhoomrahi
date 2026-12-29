-- Phase 4B: Profile Visit Tracking (Additive Only, Neon PostgreSQL Safe)
-- Adds ProfileVisit table with per-viewer-per-day uniqueness for deduplication
-- and composite indexes for fast owner view counts & recent visitor feeds.

CREATE TABLE IF NOT EXISTS "ProfileVisit" (
    "id" TEXT NOT NULL,
    "viewerId" TEXT NOT NULL,
    "viewedUserId" TEXT NOT NULL,
    "visitDay" TEXT NOT NULL,
    "visitedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProfileVisit_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ProfileVisit_viewerId_viewedUserId_visitDay_key"
    ON "ProfileVisit"("viewerId", "viewedUserId", "visitDay");

CREATE INDEX IF NOT EXISTS "ProfileVisit_viewedUserId_visitedAt_idx"
    ON "ProfileVisit"("viewedUserId", "visitedAt");

CREATE INDEX IF NOT EXISTS "ProfileVisit_viewerId_visitedAt_idx"
    ON "ProfileVisit"("viewerId", "visitedAt");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ProfileVisit_viewerId_fkey'
  ) THEN
    ALTER TABLE "ProfileVisit"
      ADD CONSTRAINT "ProfileVisit_viewerId_fkey"
      FOREIGN KEY ("viewerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ProfileVisit_viewedUserId_fkey'
  ) THEN
    ALTER TABLE "ProfileVisit"
      ADD CONSTRAINT "ProfileVisit_viewedUserId_fkey"
      FOREIGN KEY ("viewedUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
