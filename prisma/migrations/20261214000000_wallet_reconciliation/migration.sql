BEGIN;

CREATE TABLE "WalletBaselineCapture" (
  key TEXT PRIMARY KEY CHECK (key = 'v1'), "capturedAt" TIMESTAMPTZ(3) NOT NULL, snapshot TEXT NOT NULL,
  "walletCount" BIGINT NOT NULL CHECK ("walletCount" >= 0),
  "activeWallets" BIGINT NOT NULL CHECK ("activeWallets" BETWEEN 0 AND "walletCount"),
  "ledgerEntries" BIGINT NOT NULL CHECK ("ledgerEntries" >= 0)
);
CREATE TABLE "WalletBaseline" (
  "userDiscordId" TEXT PRIMARY KEY, "captureKey" TEXT NOT NULL DEFAULT 'v1',
  balance INTEGER NOT NULL, "ledgerDelta" NUMERIC(65,0) NOT NULL,
  "ledgerEntries" BIGINT NOT NULL CHECK ("ledgerEntries" >= 0), active BOOLEAN NOT NULL,
  -- Capture inserts the wallet anchors first and seals their metadata last in
  -- the same transaction. A failed or incomplete capture cannot leave orphans.
  FOREIGN KEY ("captureKey") REFERENCES "WalletBaselineCapture"(key)
    ON DELETE RESTRICT ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE "WalletReconciliationRun" (
  id TEXT PRIMARY KEY, "captureKey" TEXT NOT NULL DEFAULT 'v1'
    REFERENCES "WalletBaselineCapture"(key) ON DELETE RESTRICT ON UPDATE CASCADE,
  "checkedAt" TIMESTAMPTZ(3) NOT NULL, snapshot TEXT NOT NULL, "userDiscordId" TEXT,
  "checkedWallets" BIGINT NOT NULL CHECK ("checkedWallets" >= 0),
  "activeWallets" BIGINT NOT NULL CHECK ("activeWallets" BETWEEN 0 AND "checkedWallets"),
  "mismatchCount" BIGINT NOT NULL CHECK ("mismatchCount" BETWEEN 0 AND "checkedWallets"),
  differences JSONB NOT NULL CHECK (jsonb_typeof(differences) = 'array'), truncated BOOLEAN NOT NULL
);
CREATE INDEX "WalletReconciliationRun_checkedAt_idx" ON "WalletReconciliationRun" ("checkedAt");

CREATE FUNCTION botlog_sealed_wallet_baseline() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public."WalletBaselineCapture" WHERE key = 'v1') THEN
    RAISE EXCEPTION 'Wallet baseline is already sealed; it cannot be extended or replaced.' USING ERRCODE = '42501';
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER "WalletBaseline_sealed" BEFORE INSERT ON "WalletBaseline"
  FOR EACH STATEMENT EXECUTE FUNCTION botlog_sealed_wallet_baseline();
CREATE TRIGGER "WalletBaseline_immutable" BEFORE UPDATE OR DELETE OR TRUNCATE ON "WalletBaseline"
  FOR EACH STATEMENT EXECUTE FUNCTION botlog_reject_history_mutation();
CREATE TRIGGER "WalletBaselineCapture_immutable" BEFORE UPDATE OR DELETE OR TRUNCATE ON "WalletBaselineCapture"
  FOR EACH STATEMENT EXECUTE FUNCTION botlog_reject_history_mutation();
CREATE TRIGGER "WalletReconciliationRun_immutable" BEFORE UPDATE OR DELETE OR TRUNCATE ON "WalletReconciliationRun"
  FOR EACH STATEMENT EXECUTE FUNCTION botlog_reject_history_mutation();
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'botlog_app') THEN
    REVOKE INSERT, UPDATE, DELETE ON "WalletBaselineCapture", "WalletBaseline", "WalletReconciliationRun" FROM botlog_app;
  END IF;
END;
$$;

-- No baseline or run is created by migration. Capture is an explicit operator action.
COMMIT;
