-- CreateEnum
CREATE TYPE "ModerationStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "ReportTargetType" AS ENUM ('USER', 'PG', 'ROOMMATE', 'TRIP', 'COMMUNITY_POST', 'MESSAGE');

-- CreateEnum
CREATE TYPE "ReportStatus" AS ENUM ('OPEN', 'REVIEWED', 'RESOLVED', 'DISMISSED');

-- CreateEnum
CREATE TYPE "NotificationType" AS ENUM ('CONNECTION_REQUEST', 'CONNECTION_ACCEPTED', 'MODERATION_APPROVED', 'MODERATION_REJECTED', 'VERIFICATION_GRANTED', 'TRIP_JOINED', 'SAFETY_WARNING', 'SYSTEM');

-- AlterTable: User
ALTER TABLE "User"
  ADD COLUMN "college" TEXT,
  ADD COLUMN "interests" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "onboardingCompleted" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "isPrivate" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "showCity" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "showSaved" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "allowConnectionRequests" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "warningCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "isBanned" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "bannedAt" TIMESTAMP(3),
  ADD COLUMN "banReason" TEXT;

-- AlterTable: PG
ALTER TABLE "PG"
  ADD COLUMN "latitude" DOUBLE PRECISION,
  ADD COLUMN "longitude" DOUBLE PRECISION,
  ADD COLUMN "nearbyColleges" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "moderationStatus" "ModerationStatus" NOT NULL DEFAULT 'APPROVED',
  ADD COLUMN "rejectionReason" TEXT,
  ADD COLUMN "dataSource" TEXT NOT NULL DEFAULT 'user_submitted',
  ADD COLUMN "isDemoData" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "lastVerifiedAt" TIMESTAMP(3);

-- AlterTable: RoommateProfile
ALTER TABLE "RoommateProfile"
  ADD COLUMN "moderationStatus" "ModerationStatus" NOT NULL DEFAULT 'APPROVED',
  ADD COLUMN "rejectionReason" TEXT,
  ADD COLUMN "dataSource" TEXT NOT NULL DEFAULT 'user_submitted',
  ADD COLUMN "isDemoData" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "lastVerifiedAt" TIMESTAMP(3);

-- AlterTable: Trip
ALTER TABLE "Trip"
  ADD COLUMN "latitude" DOUBLE PRECISION,
  ADD COLUMN "longitude" DOUBLE PRECISION,
  ADD COLUMN "moderationStatus" "ModerationStatus" NOT NULL DEFAULT 'APPROVED',
  ADD COLUMN "rejectionReason" TEXT,
  ADD COLUMN "dataSource" TEXT NOT NULL DEFAULT 'user_submitted',
  ADD COLUMN "isDemoData" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "lastVerifiedAt" TIMESTAMP(3);

-- AlterTable: CommunityPost
ALTER TABLE "CommunityPost"
  ADD COLUMN "moderationStatus" "ModerationStatus" NOT NULL DEFAULT 'APPROVED',
  ADD COLUMN "rejectionReason" TEXT;

-- AlterTable: Place
ALTER TABLE "Place"
  ADD COLUMN "latitude" DOUBLE PRECISION,
  ADD COLUMN "longitude" DOUBLE PRECISION,
  ADD COLUMN "externalPlaceId" TEXT,
  ADD COLUMN "dataSource" TEXT NOT NULL DEFAULT 'curated_seed',
  ADD COLUMN "isDemoData" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "lastVerifiedAt" TIMESTAMP(3);

-- CreateTable: City
CREATE TABLE "City" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "tagline" TEXT,
    "description" TEXT,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "avgPgRentMin" INTEGER,
    "avgPgRentMax" INTEGER,
    "safetyRating" DOUBLE PRECISION,
    "transitInfo" TEXT,
    "coverImage" TEXT,
    "highlights" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "dataSource" TEXT NOT NULL DEFAULT 'curated_public_reference',
    "isDemoData" BOOLEAN NOT NULL DEFAULT false,
    "lastVerifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "City_pkey" PRIMARY KEY ("id")
);

-- CreateTable: Locality
CREATE TABLE "Locality" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "avgPgRent" INTEGER,
    "nearbyMetro" TEXT,
    "vibeTags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "safetyScore" DOUBLE PRECISION,
    "dataSource" TEXT NOT NULL DEFAULT 'curated_public_reference',
    "isDemoData" BOOLEAN NOT NULL DEFAULT false,
    "lastVerifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "cityId" TEXT NOT NULL,

    CONSTRAINT "Locality_pkey" PRIMARY KEY ("id")
);

-- CreateTable: College
CREATE TABLE "College" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "shortName" TEXT,
    "type" TEXT NOT NULL,
    "area" TEXT,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "website" TEXT,
    "dataSource" TEXT NOT NULL DEFAULT 'curated_public_reference',
    "isDemoData" BOOLEAN NOT NULL DEFAULT false,
    "lastVerifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "cityId" TEXT NOT NULL,

    CONSTRAINT "College_pkey" PRIMARY KEY ("id")
);

-- CreateTable: UserBlock
CREATE TABLE "UserBlock" (
    "id" TEXT NOT NULL,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "blockerId" TEXT NOT NULL,
    "blockedId" TEXT NOT NULL,

    CONSTRAINT "UserBlock_pkey" PRIMARY KEY ("id")
);

-- CreateTable: Report
CREATE TABLE "Report" (
    "id" TEXT NOT NULL,
    "targetType" "ReportTargetType" NOT NULL,
    "targetId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "details" TEXT,
    "status" "ReportStatus" NOT NULL DEFAULT 'OPEN',
    "adminNotes" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "reporterId" TEXT NOT NULL,
    "resolvedById" TEXT,

    CONSTRAINT "Report_pkey" PRIMARY KEY ("id")
);

-- CreateTable: Notification
CREATE TABLE "Notification" (
    "id" TEXT NOT NULL,
    "type" "NotificationType" NOT NULL,
    "title" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "link" TEXT,
    "isRead" BOOLEAN NOT NULL DEFAULT false,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "userId" TEXT NOT NULL,

    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

-- CreateTable: ChatSafetyEvent
CREATE TABLE "ChatSafetyEvent" (
    "id" TEXT NOT NULL,
    "chatId" TEXT,
    "violationType" TEXT NOT NULL,
    "snippetRedacted" TEXT NOT NULL,
    "actionTaken" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "userId" TEXT NOT NULL,

    CONSTRAINT "ChatSafetyEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "User_isBanned_idx" ON "User"("isBanned");
CREATE INDEX "PG_moderationStatus_idx" ON "PG"("moderationStatus");
CREATE INDEX "RoommateProfile_moderationStatus_idx" ON "RoommateProfile"("moderationStatus");
CREATE INDEX "Trip_moderationStatus_idx" ON "Trip"("moderationStatus");
CREATE INDEX "CommunityPost_moderationStatus_idx" ON "CommunityPost"("moderationStatus");

CREATE UNIQUE INDEX "City_slug_key" ON "City"("slug");
CREATE UNIQUE INDEX "City_name_key" ON "City"("name");
CREATE INDEX "City_slug_idx" ON "City"("slug");
CREATE INDEX "City_state_idx" ON "City"("state");

CREATE UNIQUE INDEX "Locality_cityId_name_key" ON "Locality"("cityId", "name");
CREATE INDEX "Locality_cityId_idx" ON "Locality"("cityId");

CREATE UNIQUE INDEX "College_cityId_name_key" ON "College"("cityId", "name");
CREATE INDEX "College_cityId_idx" ON "College"("cityId");

CREATE UNIQUE INDEX "UserBlock_blockerId_blockedId_key" ON "UserBlock"("blockerId", "blockedId");
CREATE INDEX "UserBlock_blockerId_idx" ON "UserBlock"("blockerId");
CREATE INDEX "UserBlock_blockedId_idx" ON "UserBlock"("blockedId");

CREATE INDEX "Report_status_createdAt_idx" ON "Report"("status", "createdAt");
CREATE INDEX "Report_targetType_targetId_idx" ON "Report"("targetType", "targetId");
CREATE INDEX "Report_reporterId_idx" ON "Report"("reporterId");

CREATE INDEX "Notification_userId_isRead_createdAt_idx" ON "Notification"("userId", "isRead", "createdAt");

CREATE INDEX "ChatSafetyEvent_userId_createdAt_idx" ON "ChatSafetyEvent"("userId", "createdAt");
CREATE INDEX "ChatSafetyEvent_violationType_idx" ON "ChatSafetyEvent"("violationType");

-- AddForeignKey
ALTER TABLE "Locality" ADD CONSTRAINT "Locality_cityId_fkey" FOREIGN KEY ("cityId") REFERENCES "City"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "College" ADD CONSTRAINT "College_cityId_fkey" FOREIGN KEY ("cityId") REFERENCES "City"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "UserBlock" ADD CONSTRAINT "UserBlock_blockerId_fkey" FOREIGN KEY ("blockerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "UserBlock" ADD CONSTRAINT "UserBlock_blockedId_fkey" FOREIGN KEY ("blockedId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Report" ADD CONSTRAINT "Report_reporterId_fkey" FOREIGN KEY ("reporterId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Report" ADD CONSTRAINT "Report_resolvedById_fkey" FOREIGN KEY ("resolvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ChatSafetyEvent" ADD CONSTRAINT "ChatSafetyEvent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
