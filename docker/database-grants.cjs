// Shared restore policy; importing this module never opens a connection.
const restoreGrantsSql = `ALTER SCHEMA public OWNER TO botlog_owner;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO botlog_app, botlog_backup;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO botlog_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO botlog_app;
ALTER DEFAULT PRIVILEGES FOR ROLE botlog_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO botlog_app;
ALTER DEFAULT PRIVILEGES FOR ROLE botlog_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO botlog_app;
-- Older backups may not contain these tables. Keep restoration compatible,
-- while never reopening history writes on schemas that do contain them.
DO $$
DECLARE table_name TEXT;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['WalletEntry', 'EconomyFlow', 'DashboardActivity'] LOOP
    IF to_regclass(format('public.%I', table_name)) IS NOT NULL THEN
      EXECUTE format('REVOKE UPDATE, DELETE ON public.%I FROM botlog_app', table_name);
    END IF;
  END LOOP;
  IF to_regclass('public."EconomyOperation"') IS NOT NULL THEN
    REVOKE UPDATE, DELETE ON public."EconomyOperation" FROM botlog_app;
    GRANT UPDATE (result) ON public."EconomyOperation" TO botlog_app;
  END IF;
  IF to_regclass('public."_prisma_migrations"') IS NOT NULL THEN
    REVOKE INSERT, UPDATE, DELETE ON public."_prisma_migrations" FROM botlog_app;
  END IF;
  IF to_regclass('public."WrappedEvent"') IS NOT NULL THEN
    REVOKE UPDATE, DELETE ON public."WrappedEvent" FROM botlog_app;
    REVOKE INSERT, UPDATE, DELETE ON public."WrappedArchive", public."WrappedDaily", public."WrappedBalanceYear", public."WrappedCoverage" FROM botlog_app;
  END IF;
  IF to_regclass('public."WalletBaselineCapture"') IS NOT NULL THEN
    REVOKE INSERT, UPDATE, DELETE ON public."WalletBaselineCapture", public."WalletBaseline", public."WalletReconciliationRun" FROM botlog_app;
  END IF;
END;
$$;`;
module.exports = { restoreGrantsSql };
