BEGIN;

-- Stop writers before comparing values. The cutover requires both services stopped.
SET LOCAL lock_timeout = '10s';
LOCK TABLE "User", "Giveaway", "Reminder" IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "User") OR EXISTS (SELECT 1 FROM "Giveaway") OR EXISTS (SELECT 1 FROM "Reminder") THEN
    IF current_setting('botlog.legacy_retirement_approved', true) IS DISTINCT FROM 'true'
      OR current_setting('botlog.rollback_window_closed', true) IS DISTINCT FROM 'true'
      OR current_setting('botlog.backup_verified', true) IS DISTINCT FROM 'true' THEN
      RAISE EXCEPTION 'Legacy field retirement blocked: approve this cutover, confirm the rollback window is closed, and verify a restorable backup in this database session.';
    END IF;
  END IF;
END;
$$;

CREATE FUNCTION pg_temp.retirement_epoch(value TEXT, scale INTEGER DEFAULT 1)
RETURNS TIMESTAMPTZ LANGUAGE plpgsql AS $$
DECLARE milliseconds NUMERIC;
BEGIN
  IF btrim(value) !~ '^[0-9]{1,15}$' THEN RETURN NULL; END IF;
  milliseconds := btrim(value)::numeric * scale;
  IF milliseconds < 0 OR milliseconds > 253402300799000 THEN RETURN NULL; END IF;
  RETURN to_timestamp(milliseconds / 1000)::timestamptz(3);
END;
$$;
CREATE FUNCTION pg_temp.retirement_integer(value TEXT)
RETURNS INTEGER LANGUAGE plpgsql AS $$
DECLARE number BIGINT;
BEGIN
  IF btrim(value) !~ '^-?[0-9]{1,10}$' THEN RETURN NULL; END IF;
  number := btrim(value)::bigint;
  IF number < -2147483648 OR number > 2147483647 THEN RETURN NULL; END IF;
  RETURN number::integer;
END;
$$;
CREATE FUNCTION pg_temp.retirement_reminder(value TEXT)
RETURNS TIMESTAMPTZ LANGUAGE plpgsql AS $$
BEGIN
  IF btrim(value) ~ '^[0-9]{11,15}$' THEN RETURN pg_temp.retirement_epoch(value); END IF;
  IF btrim(value) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,3})?(Z|[+-][0-9]{2}:[0-9]{2})$' THEN
    RETURN btrim(value)::timestamptz(3);
  END IF;
  RETURN NULL;
EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow OR invalid_time_zone_displacement_value THEN
  RETURN NULL;
END;
$$;
CREATE FUNCTION pg_temp.retirement_cooldown_matches(value TEXT, typed TIMESTAMPTZ)
RETURNS BOOLEAN LANGUAGE sql AS $$
  SELECT CASE WHEN pg_temp.retirement_epoch(value) = TIMESTAMPTZ '1970-01-01 00:00:00+00'
    THEN typed IS NULL
    ELSE pg_temp.retirement_epoch(value) IS NOT NULL AND typed IS NOT DISTINCT FROM pg_temp.retirement_epoch(value) END;
$$;

-- Fill only unambiguous missing typed values. Never overwrite a conflicting value.
UPDATE "User" SET
  "lastMessageRewardAt" = COALESCE("lastMessageRewardAt", NULLIF(pg_temp.retirement_epoch("lastMessageDate"), TIMESTAMPTZ '1970-01-01 00:00:00+00')),
  "lastRobAt" = COALESCE("lastRobAt", NULLIF(pg_temp.retirement_epoch("lastRobDate"), TIMESTAMPTZ '1970-01-01 00:00:00+00')),
  "lastHeistAt" = COALESCE("lastHeistAt", NULLIF(pg_temp.retirement_epoch("lastHeistDate"), TIMESTAMPTZ '1970-01-01 00:00:00+00')),
  "lastCoinFlipAt" = COALESCE("lastCoinFlipAt", NULLIF(pg_temp.retirement_epoch("lastCoinFlipDate"), TIMESTAMPTZ '1970-01-01 00:00:00+00')),
  "lastBodyguardAt" = COALESCE("lastBodyguardAt", NULLIF(pg_temp.retirement_epoch("lastBodyguardDate"), TIMESTAMPTZ '1970-01-01 00:00:00+00')),
  "jailDurationSeconds" = COALESCE("jailDurationSeconds", pg_temp.retirement_integer("jailTime"));
UPDATE "Giveaway" SET
  "startedAt" = COALESCE("startedAt", NULLIF(pg_temp.retirement_epoch("dateStarted", 1000), TIMESTAMPTZ '1970-01-01 00:00:00+00')),
  "endsAtTimestamp" = COALESCE("endsAtTimestamp", NULLIF(pg_temp.retirement_epoch("endsAt"), TIMESTAMPTZ '1970-01-01 00:00:00+00')),
  "entryFeeCoins" = COALESCE("entryFeeCoins", CASE WHEN pg_temp.retirement_integer("entryFee") >= 0 THEN pg_temp.retirement_integer("entryFee") END);
UPDATE "Reminder" SET "scheduledAt" = COALESCE("scheduledAt", pg_temp.retirement_reminder("dateTime"));

DO $$
DECLARE conflicts BIGINT;
BEGIN
  SELECT count(*) INTO conflicts FROM "User" WHERE (
    pg_temp.retirement_cooldown_matches("lastMessageDate", "lastMessageRewardAt")
    AND pg_temp.retirement_cooldown_matches("lastRobDate", "lastRobAt")
    AND pg_temp.retirement_cooldown_matches("lastHeistDate", "lastHeistAt")
    AND pg_temp.retirement_cooldown_matches("lastCoinFlipDate", "lastCoinFlipAt")
    AND pg_temp.retirement_cooldown_matches("lastBodyguardDate", "lastBodyguardAt")
    AND pg_temp.retirement_integer("jailTime") IS NOT NULL
    AND "jailDurationSeconds" IS NOT DISTINCT FROM pg_temp.retirement_integer("jailTime")) IS NOT TRUE;
  IF conflicts > 0 THEN RAISE EXCEPTION 'Legacy field retirement blocked: % User rows need date/duration review.', conflicts; END IF;

  -- The prior API rounded dateStarted to whole seconds while preserving milliseconds in startedAt.
  SELECT count(*) INTO conflicts FROM "Giveaway" WHERE (
    pg_temp.retirement_cooldown_matches("endsAt", "endsAtTimestamp")
    AND CASE WHEN pg_temp.retirement_epoch("dateStarted", 1000) = TIMESTAMPTZ '1970-01-01 00:00:00+00'
      THEN "startedAt" IS NULL
      ELSE pg_temp.retirement_epoch("dateStarted", 1000) IS NOT NULL AND "startedAt" IS NOT NULL
        AND round(extract(epoch FROM "startedAt")) = extract(epoch FROM pg_temp.retirement_epoch("dateStarted", 1000)) END
    AND pg_temp.retirement_integer("entryFee") >= 0
    AND "entryFeeCoins" IS NOT DISTINCT FROM pg_temp.retirement_integer("entryFee")) IS NOT TRUE;
  IF conflicts > 0 THEN RAISE EXCEPTION 'Legacy field retirement blocked: % Giveaway rows need date/fee review.', conflicts; END IF;

  SELECT count(*) INTO conflicts FROM "Reminder" WHERE pg_temp.retirement_reminder("dateTime") IS NULL
    OR "scheduledAt" IS DISTINCT FROM pg_temp.retirement_reminder("dateTime");
  IF conflicts > 0 THEN RAISE EXCEPTION 'Legacy field retirement blocked: % Reminder rows need timestamp review.', conflicts; END IF;
END;
$$;

-- A reminder repaired since the scheduler migration must not be stranded without a delivery record.
INSERT INTO "ScheduledPost" (id, "ownerDiscordId", kind, title, content, "timeZone", "nextAt", "repeatMinutes", enabled, "legacyReminderId", "createdAt", "updatedAt")
SELECT 'legacy-reminder:' || reminder.id, reminder."userId", 'REMINDER', reminder.event, COALESCE(reminder.description, ''),
  CASE WHEN reminder."timeOffset" = 8 THEN 'Asia/Manila' ELSE 'UTC' END, reminder."scheduledAt",
  CASE lower(COALESCE(reminder.repeat, '')) WHEN 'hourly' THEN 60 WHEN 'daily' THEN 1440 WHEN 'weekly' THEN 10080 END,
  lower(COALESCE(reminder.repeat, '')) IN ('','none','hourly','daily','weekly'), reminder.id, reminder."createdAt", CURRENT_TIMESTAMP
FROM "Reminder" reminder
WHERE NOT EXISTS (SELECT 1 FROM "ScheduledPost" post WHERE post."legacyReminderId" = reminder.id);

CREATE TABLE "LegacyDateArchive" (
  entity TEXT NOT NULL, "recordId" TEXT NOT NULL, legacy JSONB NOT NULL, typed JSONB NOT NULL,
  "archivedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (entity, "recordId")
);
INSERT INTO "LegacyDateArchive" (entity, "recordId", legacy, typed)
SELECT 'User', id,
  jsonb_build_object('lastMessageDate', "lastMessageDate", 'lastRobDate', "lastRobDate", 'lastHeistDate', "lastHeistDate",
    'lastCoinFlipDate', "lastCoinFlipDate", 'lastBodyguardDate', "lastBodyguardDate", 'jailTime', "jailTime"),
  jsonb_build_object('lastMessageRewardAt', "lastMessageRewardAt", 'lastRobAt', "lastRobAt", 'lastHeistAt', "lastHeistAt",
    'lastCoinFlipAt', "lastCoinFlipAt", 'lastBodyguardAt', "lastBodyguardAt", 'jailDurationSeconds', "jailDurationSeconds") FROM "User";
INSERT INTO "LegacyDateArchive" (entity, "recordId", legacy, typed)
SELECT 'Giveaway', "giveawayId", jsonb_build_object('dateStarted', "dateStarted", 'endsAt', "endsAt", 'entryFee', "entryFee"),
  jsonb_build_object('startedAt', "startedAt", 'endsAtTimestamp', "endsAtTimestamp", 'entryFeeCoins', "entryFeeCoins") FROM "Giveaway";
INSERT INTO "LegacyDateArchive" (entity, "recordId", legacy, typed)
SELECT 'Reminder', id::text, jsonb_build_object('dateTime', "dateTime"), jsonb_build_object('scheduledAt', "scheduledAt") FROM "Reminder";

CREATE FUNCTION botlog_legacy_archive_readonly() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'The legacy date retirement archive is read-only.';
END;
$$;
CREATE TRIGGER "LegacyDateArchive_readonly" BEFORE UPDATE OR DELETE ON "LegacyDateArchive"
  FOR EACH ROW EXECUTE FUNCTION botlog_legacy_archive_readonly();
CREATE TRIGGER "LegacyDateArchive_no_truncate" BEFORE TRUNCATE ON "LegacyDateArchive"
  FOR EACH STATEMENT EXECUTE FUNCTION botlog_legacy_archive_readonly();

ALTER TABLE "User" DROP COLUMN "lastMessageDate", DROP COLUMN "lastRobDate", DROP COLUMN "lastHeistDate",
  DROP COLUMN "lastCoinFlipDate", DROP COLUMN "lastBodyguardDate", DROP COLUMN "jailTime";
ALTER TABLE "Giveaway" DROP COLUMN "dateStarted", DROP COLUMN "endsAt", DROP COLUMN "entryFee";
ALTER TABLE "Reminder" DROP COLUMN "dateTime";
COMMIT;
