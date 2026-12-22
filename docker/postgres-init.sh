#!/bin/sh
set -eu
: "${OWNER_PASSWORD:?}" "${APP_PASSWORD:?}" "${BACKUP_PASSWORD:?}"
psql --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" --no-psqlrc --set=ON_ERROR_STOP=1 \
  --set=owner_password="$OWNER_PASSWORD" --set=app_password="$APP_PASSWORD" \
  --set=backup_password="$BACKUP_PASSWORD" --set=database="$POSTGRES_DB" <<'SQL'
CREATE ROLE botlog_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD :'owner_password';
CREATE ROLE botlog_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD :'app_password';
CREATE ROLE botlog_backup LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD :'backup_password';
ALTER DATABASE :"database" OWNER TO botlog_owner;
REVOKE ALL ON DATABASE :"database" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"database" TO botlog_app, botlog_backup;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
ALTER SCHEMA public OWNER TO botlog_owner;
GRANT USAGE ON SCHEMA public TO botlog_app, botlog_backup;
GRANT pg_read_all_data TO botlog_backup;
ALTER DEFAULT PRIVILEGES FOR ROLE botlog_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO botlog_app;
ALTER DEFAULT PRIVILEGES FOR ROLE botlog_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO botlog_app;
-- Release migrations narrow history/replay/migration-table privileges after
-- creating those tables and install guards that survive a restore of grants.
SQL
