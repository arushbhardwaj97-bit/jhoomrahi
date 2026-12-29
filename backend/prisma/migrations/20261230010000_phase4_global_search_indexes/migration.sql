-- Phase 4: Advanced Global Search Indexes (Neon PostgreSQL Safe, Additive Only)
-- Adds pg_trgm extension, GIN trigram indexes (gin_trgm_ops), and full-text tsvector GIN indexes
-- across User, PG, RoommateProfile, Trip, and Community searchable fields.
-- Zero destructive changes; zero custom functions required; safe with Prisma & PgBouncer.

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- ============================================================================
-- 1. USER SEARCH INDEXES
-- ============================================================================
CREATE INDEX IF NOT EXISTS "User_name_trgm_idx"
  ON "User" USING GIN (lower("name") gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "User_city_trgm_idx"
  ON "User" USING GIN (lower(coalesce("city", '')) gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "User_college_trgm_idx"
  ON "User" USING GIN (lower(coalesce("college", '')) gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "User_bio_trgm_idx"
  ON "User" USING GIN (lower(coalesce("bio", '')) gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "User_search_doc_trgm_idx"
  ON "User" USING GIN (
    lower(
      coalesce("name", '') || ' ' ||
      coalesce("city", '') || ' ' ||
      coalesce("college", '') || ' ' ||
      coalesce("bio", '')
    ) gin_trgm_ops
  );

CREATE INDEX IF NOT EXISTS "User_search_tsv_idx"
  ON "User" USING GIN (
    (
      setweight(to_tsvector('english', coalesce("name", '')), 'A') ||
      setweight(to_tsvector('english', coalesce("city", '')), 'B') ||
      setweight(to_tsvector('english', coalesce("college", '')), 'B') ||
      setweight(to_tsvector('english', coalesce("bio", '')), 'C')
    )
  );

-- ============================================================================
-- 2. PG / ACCOMMODATION SEARCH INDEXES
-- ============================================================================
CREATE INDEX IF NOT EXISTS "PG_title_trgm_idx"
  ON "PG" USING GIN (lower("title") gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "PG_city_trgm_idx"
  ON "PG" USING GIN (lower("city") gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "PG_area_trgm_idx"
  ON "PG" USING GIN (lower("area") gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "PG_description_trgm_idx"
  ON "PG" USING GIN (lower(coalesce("description", '')) gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "PG_search_doc_trgm_idx"
  ON "PG" USING GIN (
    lower(
      coalesce("title", '') || ' ' ||
      coalesce("tagline", '') || ' ' ||
      coalesce("type", '') || ' ' ||
      coalesce("city", '') || ' ' ||
      coalesce("area", '') || ' ' ||
      coalesce("description", '')
    ) gin_trgm_ops
  );

CREATE INDEX IF NOT EXISTS "PG_search_tsv_idx"
  ON "PG" USING GIN (
    (
      setweight(to_tsvector('english', coalesce("title", '')), 'A') ||
      setweight(to_tsvector('english', coalesce("tagline", '')), 'B') ||
      setweight(to_tsvector('english', coalesce("city", '')), 'A') ||
      setweight(to_tsvector('english', coalesce("area", '')), 'A') ||
      setweight(to_tsvector('english', coalesce("type", '')), 'B') ||
      setweight(to_tsvector('english', coalesce("description", '')), 'C')
    )
  );

-- ============================================================================
-- 3. ROOMMATE PROFILE SEARCH INDEXES
-- ============================================================================
CREATE INDEX IF NOT EXISTS "RoommateProfile_city_trgm_idx"
  ON "RoommateProfile" USING GIN (lower(coalesce("city", '')) gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "RoommateProfile_bio_trgm_idx"
  ON "RoommateProfile" USING GIN (lower(coalesce("bio", '')) gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "RoommateProfile_search_doc_trgm_idx"
  ON "RoommateProfile" USING GIN (
    lower(
      coalesce("city", '') || ' ' ||
      coalesce("bio", '') || ' ' ||
      coalesce("sleepHabit", '') || ' ' ||
      coalesce("foodHabit", '') || ' ' ||
      coalesce("cleanliness", '')
    ) gin_trgm_ops
  );

CREATE INDEX IF NOT EXISTS "RoommateProfile_search_tsv_idx"
  ON "RoommateProfile" USING GIN (
    (
      setweight(to_tsvector('english', coalesce("city", '')), 'A') ||
      setweight(to_tsvector('english', coalesce("sleepHabit", '')), 'B') ||
      setweight(to_tsvector('english', coalesce("foodHabit", '')), 'B') ||
      setweight(to_tsvector('english', coalesce("cleanliness", '')), 'B') ||
      setweight(to_tsvector('english', coalesce("bio", '')), 'C')
    )
  );

-- ============================================================================
-- 4. TRIP SEARCH INDEXES
-- ============================================================================
CREATE INDEX IF NOT EXISTS "Trip_title_trgm_idx"
  ON "Trip" USING GIN (lower("title") gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "Trip_destination_trgm_idx"
  ON "Trip" USING GIN (lower("destination") gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "Trip_originCity_trgm_idx"
  ON "Trip" USING GIN (lower(coalesce("originCity", '')) gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "Trip_description_trgm_idx"
  ON "Trip" USING GIN (lower(coalesce("description", '')) gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "Trip_search_doc_trgm_idx"
  ON "Trip" USING GIN (
    lower(
      coalesce("title", '') || ' ' ||
      coalesce("destination", '') || ' ' ||
      coalesce("originCity", '') || ' ' ||
      coalesce("vibe", '') || ' ' ||
      coalesce("transportMode", '') || ' ' ||
      coalesce("description", '')
    ) gin_trgm_ops
  );

CREATE INDEX IF NOT EXISTS "Trip_search_tsv_idx"
  ON "Trip" USING GIN (
    (
      setweight(to_tsvector('english', coalesce("title", '')), 'A') ||
      setweight(to_tsvector('english', coalesce("destination", '')), 'A') ||
      setweight(to_tsvector('english', coalesce("originCity", '')), 'B') ||
      setweight(to_tsvector('english', coalesce("vibe", '')), 'B') ||
      setweight(to_tsvector('english', coalesce("transportMode", '')), 'C') ||
      setweight(to_tsvector('english', coalesce("description", '')), 'C')
    )
  );

-- ============================================================================
-- 5. COMMUNITY SEARCH INDEXES
-- ============================================================================
CREATE INDEX IF NOT EXISTS "Community_name_trgm_idx"
  ON "Community" USING GIN (lower("name") gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "Community_city_trgm_idx"
  ON "Community" USING GIN (lower("city") gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "Community_category_trgm_idx"
  ON "Community" USING GIN (lower("category") gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "Community_description_trgm_idx"
  ON "Community" USING GIN (lower(coalesce("description", '')) gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "Community_search_doc_trgm_idx"
  ON "Community" USING GIN (
    lower(
      coalesce("name", '') || ' ' ||
      coalesce("category", '') || ' ' ||
      coalesce("city", '') || ' ' ||
      coalesce("description", '')
    ) gin_trgm_ops
  );

CREATE INDEX IF NOT EXISTS "Community_search_tsv_idx"
  ON "Community" USING GIN (
    (
      setweight(to_tsvector('english', coalesce("name", '')), 'A') ||
      setweight(to_tsvector('english', coalesce("category", '')), 'B') ||
      setweight(to_tsvector('english', coalesce("city", '')), 'A') ||
      setweight(to_tsvector('english', coalesce("description", '')), 'C')
    )
  );
