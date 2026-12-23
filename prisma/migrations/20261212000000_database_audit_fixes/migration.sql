BEGIN;

CREATE INDEX "WalletEntry_guildId_createdAt_idx" ON "WalletEntry" ("guildId", "createdAt");
CREATE INDEX "WalletEntry_userDiscordId_kind_eventId_guildId_idx"
  ON "WalletEntry" ("userDiscordId", kind, "eventId", "guildId");
CREATE INDEX "EconomyOperation_userDiscordId_kind_createdAt_idx"
  ON "EconomyOperation" ("userDiscordId", kind, "createdAt");

-- These records are evidence, not mutable application state. Statement triggers
-- also reject TRUNCATE and operations matching no rows, regardless of role grants.
CREATE FUNCTION botlog_reject_history_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'History records cannot be updated, deleted, or truncated.' USING ERRCODE = '42501';
END;
$$;
CREATE TRIGGER "WalletEntry_append_only" BEFORE UPDATE OR DELETE OR TRUNCATE ON "WalletEntry"
  FOR EACH STATEMENT EXECUTE FUNCTION botlog_reject_history_mutation();
CREATE TRIGGER "EconomyFlow_append_only" BEFORE UPDATE OR DELETE OR TRUNCATE ON "EconomyFlow"
  FOR EACH STATEMENT EXECUTE FUNCTION botlog_reject_history_mutation();
CREATE TRIGGER "DashboardActivity_append_only" BEFORE UPDATE OR DELETE OR TRUNCATE ON "DashboardActivity"
  FOR EACH STATEMENT EXECUTE FUNCTION botlog_reject_history_mutation();
CREATE TRIGGER "EconomyOperation_no_delete" BEFORE DELETE OR TRUNCATE ON "EconomyOperation"
  FOR EACH STATEMENT EXECUTE FUNCTION botlog_reject_history_mutation();

-- Refunds may amend results, but must never change the identity used for replay.
CREATE FUNCTION botlog_preserve_operation_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.kind, NEW."eventId", NEW."userDiscordId", NEW."createdAt") IS DISTINCT FROM
     ROW(OLD.kind, OLD."eventId", OLD."userDiscordId", OLD."createdAt") THEN
    RAISE EXCEPTION 'Operation replay identity is immutable.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "EconomyOperation_identity" BEFORE UPDATE ON "EconomyOperation"
  FOR EACH ROW EXECUTE FUNCTION botlog_preserve_operation_identity();

-- Narrow the deployed app role as well. Environments using a different role
-- still have the triggers above; the migration owner retains DDL/restore access.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'botlog_app') THEN
    REVOKE UPDATE, DELETE ON "WalletEntry", "EconomyFlow", "DashboardActivity" FROM botlog_app;
    REVOKE DELETE, UPDATE ON "EconomyOperation" FROM botlog_app;
    GRANT UPDATE (result) ON "EconomyOperation" TO botlog_app;
    REVOKE INSERT, UPDATE, DELETE ON "_prisma_migrations" FROM botlog_app;
  END IF;
END;
$$;

-- Validate existing values rather than silently rewriting an unknown outcome.
ALTER TABLE "ScheduledDelivery" ADD CONSTRAINT "ScheduledDelivery_status_check"
  CHECK (status IN ('PENDING', 'SENDING', 'SENT', 'UNCERTAIN', 'FAILED', 'CANCELLED', 'RESOLVED'));
ALTER TABLE "GiveawayRequest" ADD CONSTRAINT "GiveawayRequest_status_check"
  CHECK (status IN ('PENDING', 'DRAWN', 'SENDING', 'PUBLISHED', 'DONE', 'FAILED', 'RESOLVED'));
ALTER TABLE "GiveawayRequest" ADD CONSTRAINT "GiveawayRequest_action_check"
  CHECK (action IN ('CREATE', 'REROLL'));
ALTER TABLE "RecoveryAction" ADD CONSTRAINT "RecoveryAction_status_check"
  CHECK (status IN ('PENDING', 'SENDING', 'DONE', 'FAILED', 'UNCERTAIN', 'REFUNDED', 'RESOLVED'));
ALTER TABLE "RecoveryAction" ADD CONSTRAINT "RecoveryAction_kind_check"
  CHECK (kind IN ('ROLE_DELIVERY', 'BAIL_ROLE', 'JAIL_ROLE', 'SNIPE', 'STARBOARD'));

COMMIT;
