BEGIN;

ALTER TABLE "EconomyOperation" ADD COLUMN "compressedResult" BYTEA;
ALTER TABLE "EconomyOperation" ADD COLUMN "resultCompactedAt" TIMESTAMPTZ(3);
CREATE INDEX "EconomyOperation_resultCompactedAt_createdAt_idx" ON "EconomyOperation" ("resultCompactedAt", "createdAt");
ALTER TABLE "WalletEntry" ADD COLUMN opening BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "EventRsvp" ADD COLUMN "wrappedTracked" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "CommunityGoal" ADD COLUMN "wrappedTracked" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "WrappedEvent" (
  id BIGSERIAL PRIMARY KEY, source TEXT NOT NULL, "sourceId" TEXT NOT NULL,
  "guildId" TEXT NOT NULL DEFAULT '', "userDiscordId" TEXT, kind TEXT NOT NULL,
  "happenedAt" TIMESTAMPTZ(3) NOT NULL, "recordedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT clock_timestamp(), details JSONB NOT NULL
);
CREATE UNIQUE INDEX "WrappedEvent_source_sourceId_key" ON "WrappedEvent" (source, "sourceId");
CREATE INDEX "WrappedEvent_recordedAt_id_idx" ON "WrappedEvent" ("recordedAt", id);
CREATE INDEX "WrappedEvent_guildId_happenedAt_idx" ON "WrappedEvent" ("guildId", "happenedAt");
CREATE TABLE "WrappedArchive" (
  id TEXT PRIMARY KEY, version INTEGER NOT NULL CHECK (version = 1), "eventCount" INTEGER NOT NULL CHECK ("eventCount" > 0),
  "minAt" TIMESTAMPTZ(3) NOT NULL, "maxAt" TIMESTAMPTZ(3) NOT NULL, payload BYTEA NOT NULL,
  sha256 TEXT NOT NULL, "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "WrappedArchive_minAt_maxAt_idx" ON "WrappedArchive" ("minAt", "maxAt");
CREATE TABLE "WrappedDaily" (
  "guildId" TEXT NOT NULL, "userDiscordId" TEXT NOT NULL, day TEXT NOT NULL,
  metric TEXT NOT NULL, dimension TEXT NOT NULL, totals JSONB NOT NULL,
  PRIMARY KEY ("guildId", "userDiscordId", day, metric, dimension)
);
CREATE TABLE "WrappedBalanceYear" (
  "userDiscordId" TEXT NOT NULL, year INTEGER NOT NULL, state JSONB NOT NULL,
  PRIMARY KEY ("userDiscordId", year)
);
CREATE TABLE "WrappedCoverage" (key TEXT PRIMARY KEY, "startedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT clock_timestamp());
INSERT INTO "WrappedCoverage" (key) VALUES ('v1');

-- Capture facts inside the source transaction. A rollback also rolls back tracking.
-- clock_timestamp avoids interpreting timestamp-without-zone source columns.
CREATE FUNCTION botlog_wrapped_capture() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE r JSONB; context JSONB; guild_id TEXT; user_id TEXT; fact_kind TEXT; fact_id TEXT; data JSONB;
  fact_at TIMESTAMPTZ := clock_timestamp();
BEGIN
  IF TG_TABLE_NAME NOT IN ('EconomyOperation', 'QuestClaim') THEN fact_id := NEW.id::text; END IF;
  IF TG_TABLE_NAME = 'EconomyOperation' THEN
    r := NEW.result;
    IF (
      (NEW.kind = 'message_reward' AND r->>'status' = 'awarded') OR
      NEW.kind IN ('daily_reward', 'transfer', 'community_contribution', 'bail') OR
      (NEW.kind = 'robbery' AND r->>'status' = 'resolved') OR
      (NEW.kind IN ('holdup', 'heist') AND jsonb_typeof(r->'success') = 'boolean') OR
      (NEW.kind IN ('coinflip', 'roulette') AND r->>'status' = 'settled')
    ) IS NOT TRUE THEN RETURN NEW; END IF;
    context := NULLIF(current_setting('botlog.wallet_context', true), '')::jsonb;
    guild_id := COALESCE(r->>'guildId', context->>'guildId', '');
    user_id := NEW."userDiscordId";
    fact_kind := NEW.kind;
    fact_id := jsonb_build_array(NEW.kind, NEW."eventId")::text;
    data := (r - ARRAY['guildId', 'consumedItems', 'recipient', 'requestId']) ||
      jsonb_build_object('userId', user_id, 'leaderId', user_id, 'eventId', NEW."eventId");
    IF NEW.kind = 'daily_reward' AND NEW."eventId" ~ ':[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
      data := data || jsonb_build_object('processedAt', fact_at);
      fact_at := right(NEW."eventId", 10)::date::timestamp AT TIME ZONE 'Asia/Manila';
    END IF;
  ELSIF TG_TABLE_NAME = 'WalletEntry' THEN
    guild_id := COALESCE(NEW."guildId", ''); user_id := NEW."userDiscordId"; fact_kind := 'wallet';
    data := jsonb_build_object('walletId', NEW.id::text, 'delta', NEW.delta::text, 'balance', NEW.balance,
      'kind', NEW.kind, 'opening', NEW.opening, 'eventId', NEW."eventId");
  ELSIF TG_TABLE_NAME = 'EconomyFlow' THEN
    guild_id := NEW."guildId"; fact_kind := 'economy_flow';
    data := jsonb_build_object('kind', NEW.kind, 'supplyDelta', NEW."supplyDelta"::text, 'bankDelta', NEW."bankDelta"::text);
  ELSIF TG_TABLE_NAME = 'ItemPurchase' THEN
    guild_id := NEW."guildId"; user_id := NEW."userDiscordId"; fact_kind := 'purchase';
    data := jsonb_build_object('itemId', NEW."itemId", 'itemName', NEW."itemName", 'paid', NEW.paid);
  ELSIF TG_TABLE_NAME = 'QuestClaim' THEN
    SELECT "guildId" INTO guild_id FROM "Quest" WHERE id = NEW."questId";
    user_id := NEW."userDiscordId"; fact_kind := 'quest_claim';
    fact_id := jsonb_build_array(NEW."questId", user_id)::text;
    data := jsonb_build_object('questId', NEW."questId", 'title', NEW.title, 'reward', NEW.reward);
  END IF;
  INSERT INTO "WrappedEvent" (source, "sourceId", "guildId", "userDiscordId", kind, "happenedAt", details)
    VALUES (TG_TABLE_NAME, fact_id, guild_id, user_id, fact_kind, fact_at, data);
  RETURN NEW;
END;
$$;
CREATE TRIGGER "WalletEntry_wrapped" AFTER INSERT ON "WalletEntry" FOR EACH ROW EXECUTE FUNCTION botlog_wrapped_capture();
CREATE TRIGGER "EconomyFlow_wrapped" AFTER INSERT ON "EconomyFlow" FOR EACH ROW EXECUTE FUNCTION botlog_wrapped_capture();
CREATE TRIGGER "ItemPurchase_wrapped" AFTER INSERT ON "ItemPurchase" FOR EACH ROW EXECUTE FUNCTION botlog_wrapped_capture();
CREATE TRIGGER "EconomyOperation_wrapped" AFTER INSERT ON "EconomyOperation" FOR EACH ROW EXECUTE FUNCTION botlog_wrapped_capture();
CREATE TRIGGER "QuestClaim_wrapped" AFTER INSERT ON "QuestClaim" FOR EACH ROW EXECUTE FUNCTION botlog_wrapped_capture();

CREATE OR REPLACE FUNCTION botlog_record_wallet_change() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE previous_cash BIGINT := 0; next_cash INTEGER := 0; discord_id TEXT; details JSONB;
BEGIN
  details := NULLIF(current_setting('botlog.wallet_context', true), '')::jsonb;
  IF TG_OP <> 'INSERT' THEN previous_cash := OLD.cash; discord_id := OLD."discordId"; END IF;
  IF TG_OP <> 'DELETE' THEN next_cash := NEW.cash; discord_id := NEW."discordId"; END IF;
  IF previous_cash <> next_cash OR TG_OP = 'INSERT' THEN
    INSERT INTO "WalletEntry" ("userDiscordId", "guildId", delta, balance, kind, "eventId", "actorDiscordId", opening)
    VALUES (discord_id, details->>'guildId', next_cash::bigint - previous_cash, next_cash,
      COALESCE(details->>'kind', CASE WHEN TG_OP = 'INSERT' THEN 'wallet_opened'
        WHEN TG_OP = 'DELETE' THEN 'wallet_closed' ELSE 'wallet_update' END),
      details->>'eventId', details->>'actorDiscordId', TG_OP = 'INSERT');
  END IF;
  RETURN NULL;
END;
$$;

-- Attendance corrections subtract the original observation before adding its
-- replacement. Cancellation reverses attendance, even after prior compaction.
CREATE FUNCTION botlog_wrapped_attendance() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE guild_id TEXT; is_cancelled BOOLEAN; event_at TIMESTAMPTZ;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD."attendedAt" IS NOT DISTINCT FROM NEW."attendedAt" THEN RETURN NEW; END IF;
  SELECT "guildId", cancelled, "startsAt" INTO guild_id, is_cancelled, event_at FROM "CommunityEvent" WHERE id = NEW."eventId";
  NEW."wrappedTracked" := NEW."attendedAt" IS NOT NULL;
  IF is_cancelled THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND OLD."attendedAt" IS NOT NULL AND OLD."wrappedTracked" THEN
    INSERT INTO "WrappedEvent" (source,"sourceId","guildId","userDiscordId",kind,"happenedAt",details)
    VALUES ('EventRsvp',gen_random_uuid()::text,guild_id,NEW."userDiscordId",'attendance',event_at,
      jsonb_build_object('eventId',NEW."eventId",'count',-1));
  END IF;
  IF NEW."attendedAt" IS NOT NULL THEN
    INSERT INTO "WrappedEvent" (source,"sourceId","guildId","userDiscordId",kind,"happenedAt",details)
    VALUES ('EventRsvp',gen_random_uuid()::text,guild_id,NEW."userDiscordId",'attendance',event_at,
      jsonb_build_object('eventId',NEW."eventId",'count',1));
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "EventRsvp_wrapped" BEFORE INSERT OR UPDATE OF "attendedAt" ON "EventRsvp"
  FOR EACH ROW EXECUTE FUNCTION botlog_wrapped_attendance();
CREATE FUNCTION botlog_wrapped_event_cancel() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF OLD.cancelled IS DISTINCT FROM NEW.cancelled OR OLD."startsAt" IS DISTINCT FROM NEW."startsAt" THEN
    INSERT INTO "WrappedEvent" (source,"sourceId","guildId","userDiscordId",kind,"happenedAt",details)
    SELECT 'CommunityEvent',gen_random_uuid()::text,NEW."guildId",rsvp."userDiscordId",'attendance',change.at,
      jsonb_build_object('eventId',NEW.id,'count',change.count)
    FROM "EventRsvp" rsvp CROSS JOIN LATERAL (VALUES
      (OLD."startsAt", CASE WHEN OLD.cancelled THEN 0 ELSE -1 END),
      (NEW."startsAt", CASE WHEN NEW.cancelled THEN 0 ELSE 1 END)) change(at, count)
    WHERE rsvp."eventId" = NEW.id AND rsvp."attendedAt" IS NOT NULL AND rsvp."wrappedTracked" AND change.count <> 0;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "CommunityEvent_wrapped" AFTER UPDATE OF cancelled, "startsAt" ON "CommunityEvent"
  FOR EACH ROW EXECUTE FUNCTION botlog_wrapped_event_cancel();

CREATE FUNCTION botlog_wrapped_goal() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF OLD."achievedAt" IS NOT DISTINCT FROM NEW."achievedAt" THEN RETURN NEW; END IF;
  NEW."wrappedTracked" := NEW."achievedAt" IS NOT NULL;
  IF OLD."achievedAt" IS NOT NULL AND OLD."wrappedTracked" THEN
    INSERT INTO "WrappedEvent" (source,"sourceId","guildId",kind,"happenedAt",details)
    VALUES ('CommunityGoal',gen_random_uuid()::text,NEW."guildId",'goal_achieved',OLD."achievedAt" AT TIME ZONE 'UTC',
      jsonb_build_object('goalId',NEW.id,'title',NEW.title,'count',-1));
  END IF;
  IF NEW."achievedAt" IS NOT NULL THEN
    INSERT INTO "WrappedEvent" (source,"sourceId","guildId",kind,"happenedAt",details)
    VALUES ('CommunityGoal',gen_random_uuid()::text,NEW."guildId",'goal_achieved',NEW."achievedAt" AT TIME ZONE 'UTC',
      jsonb_build_object('goalId',NEW.id,'title',NEW.title,'count',1));
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "CommunityGoal_wrapped" BEFORE UPDATE OF "achievedAt" ON "CommunityGoal"
  FOR EACH ROW EXECUTE FUNCTION botlog_wrapped_goal();

CREATE TRIGGER "WrappedEvent_immutable" BEFORE UPDATE ON "WrappedEvent"
  FOR EACH STATEMENT EXECUTE FUNCTION botlog_reject_history_mutation();
CREATE TRIGGER "WrappedArchive_immutable" BEFORE UPDATE OR DELETE OR TRUNCATE ON "WrappedArchive"
  FOR EACH STATEMENT EXECUTE FUNCTION botlog_reject_history_mutation();
CREATE TRIGGER "WrappedCoverage_immutable" BEFORE UPDATE OR DELETE OR TRUNCATE ON "WrappedCoverage"
  FOR EACH STATEMENT EXECUTE FUNCTION botlog_reject_history_mutation();
-- An ordinary result amendment (for example, a refund) replaces compressed state.
CREATE FUNCTION botlog_wrapped_result_encoding() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW."compressedResult" IS NOT DISTINCT FROM OLD."compressedResult" THEN
    NEW."compressedResult" := NULL; NEW."resultCompactedAt" := NULL;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "EconomyOperation_result_encoding" BEFORE UPDATE OF result ON "EconomyOperation"
  FOR EACH ROW EXECUTE FUNCTION botlog_wrapped_result_encoding();
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'botlog_app') THEN
    REVOKE UPDATE, DELETE ON "WrappedEvent" FROM botlog_app;
    REVOKE INSERT, UPDATE, DELETE ON "WrappedArchive", "WrappedDaily", "WrappedBalanceYear", "WrappedCoverage" FROM botlog_app;
  END IF;
END;
$$;
COMMIT;
