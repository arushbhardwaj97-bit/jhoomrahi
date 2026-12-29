-- Phase 2 Performance Indexes for frequent filters, sorts, moderation queues, and geo lookups

CREATE INDEX IF NOT EXISTS "User_createdAt_idx" ON "User"("createdAt");

CREATE INDEX IF NOT EXISTS "PG_rating_idx" ON "PG"("rating");
CREATE INDEX IF NOT EXISTS "PG_moderationStatus_city_rent_idx" ON "PG"("moderationStatus", "city", "rent");
CREATE INDEX IF NOT EXISTS "PG_createdAt_idx" ON "PG"("createdAt");
CREATE INDEX IF NOT EXISTS "PG_latitude_longitude_idx" ON "PG"("latitude", "longitude");

CREATE INDEX IF NOT EXISTS "RoommateProfile_moderationStatus_city_budget_idx" ON "RoommateProfile"("moderationStatus", "city", "budget");
CREATE INDEX IF NOT EXISTS "RoommateProfile_createdAt_idx" ON "RoommateProfile"("createdAt");

CREATE INDEX IF NOT EXISTS "Trip_originCity_idx" ON "Trip"("originCity");
CREATE INDEX IF NOT EXISTS "Trip_moderationStatus_startDate_idx" ON "Trip"("moderationStatus", "startDate");
CREATE INDEX IF NOT EXISTS "Trip_createdAt_idx" ON "Trip"("createdAt");
CREATE INDEX IF NOT EXISTS "Trip_latitude_longitude_idx" ON "Trip"("latitude", "longitude");

CREATE INDEX IF NOT EXISTS "Community_membersCount_idx" ON "Community"("membersCount");
CREATE INDEX IF NOT EXISTS "Community_createdAt_idx" ON "Community"("createdAt");

CREATE INDEX IF NOT EXISTS "CommunityPost_moderationStatus_createdAt_idx" ON "CommunityPost"("moderationStatus", "createdAt");

CREATE INDEX IF NOT EXISTS "Connection_status_updatedAt_idx" ON "Connection"("status", "updatedAt");

CREATE INDEX IF NOT EXISTS "Place_createdAt_idx" ON "Place"("createdAt");
CREATE INDEX IF NOT EXISTS "Place_latitude_longitude_idx" ON "Place"("latitude", "longitude");

CREATE INDEX IF NOT EXISTS "City_latitude_longitude_idx" ON "City"("latitude", "longitude");
CREATE INDEX IF NOT EXISTS "Locality_latitude_longitude_idx" ON "Locality"("latitude", "longitude");
CREATE INDEX IF NOT EXISTS "College_latitude_longitude_idx" ON "College"("latitude", "longitude");

CREATE INDEX IF NOT EXISTS "Notification_userId_createdAt_idx" ON "Notification"("userId", "createdAt");
