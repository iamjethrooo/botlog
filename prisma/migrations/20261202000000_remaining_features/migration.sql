ALTER TYPE "DashboardActivityKind" ADD VALUE 'SCHEDULE_CHANGE';
ALTER TYPE "DashboardActivityKind" ADD VALUE 'RECOVERY_CHANGE';
ALTER TYPE "DashboardActivityKind" ADD VALUE 'COMMUNITY_CHANGE';
ALTER TYPE "DashboardActivityKind" ADD VALUE 'OPERATOR_SETTINGS';
ALTER TABLE "TempChannel" ADD COLUMN "previousOwnerDiscordId" TEXT, ADD COLUMN "ownershipPending" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "ScheduledPost" (
  id TEXT PRIMARY KEY, "ownerDiscordId" TEXT NOT NULL, "guildId" TEXT, "channelId" TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('REMINDER','ANNOUNCEMENT')), title TEXT NOT NULL, content TEXT NOT NULL,
  "timeZone" TEXT NOT NULL DEFAULT 'Asia/Manila', "nextAt" TIMESTAMPTZ(3) NOT NULL, "repeatMinutes" INTEGER CHECK ("repeatMinutes" >= 60),
  enabled BOOLEAN NOT NULL DEFAULT true, "legacyReminderId" INTEGER UNIQUE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
  CHECK ((kind = 'REMINDER' AND "guildId" IS NULL AND "channelId" IS NULL) OR
    (kind = 'ANNOUNCEMENT' AND "guildId" IS NOT NULL AND "channelId" IS NOT NULL))
);
CREATE INDEX "ScheduledPost_enabled_nextAt_idx" ON "ScheduledPost" (enabled, "nextAt");
CREATE INDEX "ScheduledPost_ownerDiscordId_createdAt_idx" ON "ScheduledPost" ("ownerDiscordId", "createdAt");
CREATE INDEX "ScheduledPost_guildId_createdAt_idx" ON "ScheduledPost" ("guildId", "createdAt");
CREATE TABLE "ScheduledDelivery" (
  id TEXT PRIMARY KEY, "scheduleId" TEXT NOT NULL REFERENCES "ScheduledPost"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "occurrenceAt" TIMESTAMPTZ(3) NOT NULL, status TEXT NOT NULL DEFAULT 'PENDING', "messageId" TEXT, error TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX "ScheduledDelivery_scheduleId_occurrenceAt_key" ON "ScheduledDelivery" ("scheduleId", "occurrenceAt");
CREATE INDEX "ScheduledDelivery_status_updatedAt_idx" ON "ScheduledDelivery" (status, "updatedAt");
CREATE TABLE "RecoveryAction" (
  id TEXT PRIMARY KEY, "guildId" TEXT NOT NULL, "userDiscordId" TEXT NOT NULL, kind TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING', "roleId" TEXT, "channelId" TEXT, "messageId" TEXT, "sourceMessageId" TEXT, "sourceChannelId" TEXT, amount INTEGER NOT NULL DEFAULT 0,
  note TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "RecoveryAction_guildId_status_updatedAt_idx" ON "RecoveryAction" ("guildId", status, "updatedAt");
CREATE TABLE "EconomyPolicy" (
  "guildId" TEXT PRIMARY KEY, "streakEnabled" BOOLEAN NOT NULL DEFAULT false, "streakBonus" INTEGER NOT NULL DEFAULT 0 CHECK ("streakBonus" >= 0),
  "streakLimit" INTEGER NOT NULL DEFAULT 7 CHECK ("streakLimit" BETWEEN 1 AND 365), "dailyRewardCap" INTEGER NOT NULL DEFAULT 2147483647 CHECK ("dailyRewardCap" >= 0)
);
CREATE TABLE "DailyStreak" ("userDiscordId" TEXT PRIMARY KEY, "lastDay" TEXT NOT NULL, days INTEGER NOT NULL CHECK (days > 0));
CREATE TABLE "CommunityGoal" (
  id TEXT PRIMARY KEY, "guildId" TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL,
  target INTEGER NOT NULL CHECK (target > 0), contributed INTEGER NOT NULL DEFAULT 0 CHECK (contributed >= 0 AND contributed <= target),
  enabled BOOLEAN NOT NULL DEFAULT true, "achievedAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "CommunityGoal_guildId_createdAt_idx" ON "CommunityGoal" ("guildId", "createdAt");
CREATE TABLE "OperatorSettings" ("guildId" TEXT PRIMARY KEY, "alertChannelId" TEXT, "alertsEnabled" BOOLEAN NOT NULL DEFAULT false);

-- Migrate readable reminders without guessing ambiguous date text or recurrence.
INSERT INTO "ScheduledPost" (id, "ownerDiscordId", kind, title, content, "nextAt", "repeatMinutes", enabled, "legacyReminderId", "updatedAt")
SELECT 'legacy-reminder:' || id, "userId", 'REMINDER', event, COALESCE(description, ''), "scheduledAt",
  CASE lower(COALESCE(repeat, '')) WHEN 'daily' THEN 1440 WHEN 'weekly' THEN 10080 WHEN 'hourly' THEN 60 END,
  lower(COALESCE(repeat, '')) IN ('','none','daily','weekly','hourly'), id, CURRENT_TIMESTAMP
FROM "Reminder" WHERE "scheduledAt" IS NOT NULL;
