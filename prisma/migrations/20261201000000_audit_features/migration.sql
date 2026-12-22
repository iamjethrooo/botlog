ALTER TYPE "DashboardActivityKind" ADD VALUE IF NOT EXISTS 'WELCOME_SETTINGS';
ALTER TYPE "DashboardActivityKind" ADD VALUE IF NOT EXISTS 'ECONOMY_SETTINGS';
ALTER TYPE "DashboardActivityKind" ADD VALUE IF NOT EXISTS 'ITEM_CHANGE';
ALTER TYPE "DashboardActivityKind" ADD VALUE IF NOT EXISTS 'GIVEAWAY_CHANGE';

CREATE TABLE "GiveawayRequest" (
  id TEXT PRIMARY KEY, "guildId" TEXT NOT NULL, action TEXT NOT NULL, payload JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING', "messageId" TEXT, winners TEXT[] NOT NULL DEFAULT '{}', error TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "GiveawayRequest_status_createdAt_idx" ON "GiveawayRequest" (status, "createdAt");

CREATE TABLE "WalletEntry" (
  "id" BIGSERIAL PRIMARY KEY,
  "userDiscordId" TEXT NOT NULL,
  "guildId" TEXT,
  "delta" BIGINT NOT NULL,
  "balance" INTEGER NOT NULL,
  "kind" TEXT NOT NULL,
  "eventId" TEXT,
  "actorDiscordId" TEXT,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "WalletEntry_userDiscordId_createdAt_id_idx"
  ON "WalletEntry" ("userDiscordId", "createdAt" DESC, "id" DESC);
CREATE INDEX "EconomyOperation_userDiscordId_createdAt_idx"
  ON "EconomyOperation" ("userDiscordId", "createdAt");

CREATE FUNCTION botlog_record_wallet_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  previous_cash BIGINT := 0;
  next_cash INTEGER := 0;
  discord_id TEXT;
  details JSONB;
BEGIN
  details := NULLIF(current_setting('botlog.wallet_context', true), '')::jsonb;
  IF TG_OP <> 'INSERT' THEN previous_cash := OLD.cash; discord_id := OLD."discordId"; END IF;
  IF TG_OP <> 'DELETE' THEN next_cash := NEW.cash; discord_id := NEW."discordId"; END IF;
  IF previous_cash <> next_cash OR TG_OP = 'INSERT' THEN
    INSERT INTO "WalletEntry" ("userDiscordId", "guildId", delta, balance, kind, "eventId", "actorDiscordId")
    VALUES (discord_id, details->>'guildId', next_cash::bigint - previous_cash, next_cash,
      COALESCE(details->>'kind', CASE WHEN TG_OP = 'INSERT' THEN 'wallet_opened'
        WHEN TG_OP = 'DELETE' THEN 'wallet_closed' ELSE 'wallet_update' END),
      details->>'eventId', details->>'actorDiscordId');
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER botlog_wallet_history AFTER INSERT OR UPDATE OF cash OR DELETE ON "User"
  FOR EACH ROW EXECUTE FUNCTION botlog_record_wallet_change();
