# PostgreSQL operations and recovery

This optional deployment replaces Neon with PostgreSQL in Docker. The dashboard
connects to PostgreSQL; the bot continues using the dashboard API. Existing Neon
release manifests still work. No schema migrations run during container startup.

## Objectives and limits

| Item | Default |
| --- | --- |
| Production host | Ubuntu 24.04 LTS, Docker Engine, Node.js 22, Compose 2.30+ |
| Windows host | Docker Desktop in Linux container mode; Node.js 22 |
| Planning capacity | 2 vCPU, 4 GB RAM; Lavalink stays external |
| Backup | Every 30 minutes; compressed logical database archive |
| Remote storage | Existing Google Drive through rclone crypt |
| Recovery point | At most one hour under healthy backup/upload operation |
| Recovery time | Target two hours after a replacement host and recovery kit are ready; measure with real data |
| Local retention | 24 hours, plus explicitly protected backups |
| Remote retention | Latest 48 snapshots, latest snapshot in each of 14 UTC days and 4 Monday-based UTC weeks; overlaps deduplicated |
| Restore test | Weekly; fresh volume, no network, 1 CPU and 1 GiB RAM |

There is no replication, automatic failover, or point-in-time recovery between
snapshots. Losing the host loses all changes after the latest uploaded snapshot.
Google Drive quota, connectivity and OAuth authorization must remain healthy.
Do not treat a Docker volume, VPS snapshot, or successful dump command as proof
of recoverability. The weekly test actually downloads and restores a backup.

The backup reserve must fit at least 50 estimated archive sizes locally plus
`minFreeBytes`, and 67 remotely. Protected backups require additional capacity.
Also reserve disk for the live database, Docker images, Redis, bot files, logs,
and a restored database with indexes (potentially much larger than its dump).
Set `archiveEstimateBytes` above a measured full archive with growth headroom;
an archive exceeding that estimate fails rather than overcommitting storage.
No retention is silently shortened to fit a quota.

Before allocating a restored cluster, the CLI also checks free space inside the
Docker volume filesystem (which differs from the Windows backup directory).
It requires the reserve plus the larger of twice the recorded database size or
eight archive sizes. This margin is a preflight estimate, not a storage quota.

## Application history retention

[Wallet reconciliation](wallet-reconciliation.md) provides an explicit, immutable
starting baseline and read-only comparisons against retained wallet entries.
Optional saved check reports and the baseline are included in database backups;
they are never created automatically during migration or application startup.
Reconciliation reports differences and does not repair balances.

[BBC Wrapped tracking](bbc-wrapped.md) adds an explicit operator compactor for
Wrapped staging facts and sufficiently large replay-result payloads. It verifies
compressed archives before replacing staging rows, retains payment receipts, and
does not prune the business histories listed below. It is never run at startup
or automatically by the backup scheduler. Archive tables are included in database
backups and restore checks.

Keep wallet entries, economy flows, operation replay records, purchase history,
quest claims, and the legacy-date archive. Replay records are part of duplicate
payment prevention, not disposable logs. Keep unresolved deliveries, recovery
actions, and giveaway requests until their outcomes are understood. Preserve the
audit record for permission changes, coin corrections, and attendance changes.

Completed scheduled deliveries older than one year are archival candidates.
The service monitoring page reports their count without reading personal reminder
contents. There is no automatic deletion or pruning in this release. Before an
archive or deletion, approve the exact scope, export and verify the records,
confirm that schedule occurrence deduplication remains intact, and retain a tested
restore path. Deleting a completed occurrence can allow a later replay to send
again, so age alone is insufficient authorization to remove it.

Keep database query logging disabled during routine operation. Restrict any
temporary diagnostic logs to operators and remove them according to the host's
approved log policy; never commit them or raw recovery evidence to Git.

## Prepare private configuration

Keep all filled files outside every source checkout. Example locations are
`/etc/botlog` and `/var/lib/botlog-backups/production` on Ubuntu, or
`C:/private/botlog-production` on Windows. Each backup directory belongs to one
environment and must not contain symlinks or unrelated files.

On Linux, create private directories with mode 700 and files with mode 600.
Run the scheduled job as a dedicated `botlog-backup` user with Docker access.
Docker-group access effectively grants host administrator access; protect that
account. Give it ownership of its configuration, rclone file and backup folder.
On Windows, remove inherited access from private folders and grant the current
operator and SYSTEM access through the folder's Security properties. The CLI
checks Unix permission bits; Windows ACLs require operator review.

Copy the following templates and fill the private copies:

- `docker/releases.postgres.example.json`: both environment entries, existing
  app/Redis image IDs, PostgreSQL image ID, major and credential-file paths.
- `docker/postgres.env.example`: four independent random passwords per
  environment, each at least 24 characters. Values are literal, unquoted.
- `docker/database.example.json`: one operator configuration per environment.
  Its inline `release` contains only that environment's runtime paths and reviewed
  image/database settings. Create the backup directory before running it and
  replace the example archive estimate.
- Existing bot/dashboard runtime templates. Set dashboard `DATABASE_URL` to
  `postgresql://botlog_app:URL_ENCODED_PASSWORD@postgres/botlog_production?sslmode=disable`
  or use `botlog_development`. URL-encode the application password once; the raw
  password remains in the PostgreSQL credential file. Never use the owner or
  bootstrap password in dashboard configuration.

The release `database` object accepts `mode`, `image`, `major`, `credentialsFile`
and optional `volume`. Omitting it preserves the reviewed Neon behavior;
`{"mode":"neon"}` is also valid. The optional volume must begin with
`botlog-ENVIRONMENT_postgres_`; it is used for promoting a recovered volume.
Defaults are `botlog-production_postgres_data` and
`botlog-development_postgres_data`. Development and production share no
credentials, runtime files, PostgreSQL processes, volumes or networks.

Routine database commands validate the inline release for the explicitly selected
environment without loading the other environment's credentials. Deployment
commands still use the paired release manifest and check cross-environment secret
and path reuse. Existing operator files containing `releaseManifest` remain
supported and retain paired validation. Supply exactly one of `release` or
`releaseManifest`; ambiguous configurations are rejected.

Backup and restore checks read the required migration names from the immutable
dashboard image in that operator configuration, not from the working checkout.
Keep that reviewed image available locally: the check never builds or pulls it.
This allows a backup before applying migrations for a newer application release.
Missing migrations required by the configured image and unfinished migrations
still fail the check. Application startup keeps its separate migration gate;
backup success does not mean a newer application is ready to start.

Create two private text files per environment: a Healthchecks backup ping URL
and a separate verification ping URL. Put only the URL in each file and reference
their absolute paths in the operator configuration. The default alert path is
Healthchecks, which delivers immediate failure, missed-run and recovery alerts.
An optional `discordWebhookFile` enables the previous additional direct failure
webhook; omit it to avoid duplicate Discord alerts. Notification bodies never
contain database rows, connection strings, child-process output or credentials.

## Choose and build the PostgreSQL image

First inspect the source database's `SHOW server_version_num`, size, schemas,
extensions and migration history through its reviewed direct TLS endpoint.
Use the **same major** for this first transfer. The example major 15 is not a
claim about your live Neon server. Review required extensions against the
official Debian PostgreSQL image; stop if an extension or cross-schema
dependency cannot be reproduced. The migration export below includes only the
application's `public` schema and excludes Neon-managed objects.

Choose a reviewed `postgres:MAJOR-bookworm` digest, acquire it explicitly, and
build a local image. Replace placeholders before running these commands:

```text
docker build --pull=false -f docker/postgres.Dockerfile --build-arg POSTGRES_BASE=postgres:MAJOR-bookworm@sha256:REVIEWED_DIGEST -t botlog-postgres:RELEASE .
docker image inspect botlog-postgres:RELEASE --format "{{.Id}}"
```

Record the resulting immutable local image ID in each release. On Windows add
`--context desktop-linux` immediately after `docker`. On a replacement host,
load the reviewed image from the recovery kit before using the release script;
the deployment path never builds or pulls images automatically.

The custom image initializes these roles only on an empty data directory:

| Role | Responsibility |
| --- | --- |
| `postgres` | Bootstrap administrator; never used by the application |
| `botlog_owner` | Schema ownership and explicitly approved migrations/restores |
| `botlog_app` | Runtime DML and sequence use, with protected history/replay tables and no schema creation |
| `botlog_backup` | Read-only dumps through `pg_read_all_data` |

Defaults grant future tables/sequences created by `botlog_owner` to the app.
The database audit migration narrows existing grants: wallet entries, economy
flows, and dashboard activity permit reads/inserts only; replay records permit
reads/inserts and updates to `result` only; migration history is read-only to the
app. Database triggers additionally reject history mutation, replay deletion and
truncation, and replay identity changes. Refund result updates and wallet-trigger
inserts are supported. The restore grant policy reapplies these restrictions to
tables present in the backup, including backups predating the audit migration.
Older backups gain the triggers only when their compatible migration is applied.
Always run migrations as that owner. Objects created as another administrator
need explicit ownership and grant review. The image mounts the parent directory
and explicitly sets `PGDATA=/var/lib/postgresql/MAJOR/docker`, including for
older majors; never change the major against an existing data directory.

Configuration validation, without starting services:

```text
node scripts/deployment.cjs check /etc/botlog/releases.json production
```

After explicit production approval, initialize only PostgreSQL:

```text
node scripts/deployment.cjs database-up /etc/botlog/releases.json production --approved-start --approved-production-action
```

For development replace the environment and omit the production approval flag.
An empty database intentionally fails the dashboard migration gate. Import the
existing database using the procedure below. A genuinely new installation
still requires the project's separately approved Prisma migration workflow;
`database-up` neither creates application tables nor marks migrations applied.

## Configure Google Drive encryption and monitoring

Install rclone on the host and use a personal Google OAuth client with the Drive
API enabled. Use `drive.file` scope and a dedicated rclone-created folder.
Follow [rclone Drive setup](https://rclone.org/drive/) and its
[headless authorization instructions](https://rclone.org/remote_setup/), using
the same rclone version on the authorizing computer and VPS. Avoid OAuth
Testing status for unattended use: applicable testing-mode refresh tokens
expire after seven days. Reauthorize if tokens are revoked or expire.

Interactive setup, with the explicit private configuration file:

```text
rclone --config /etc/botlog/rclone.conf config
```

Configure these remotes (names may differ if the operator JSON agrees):

```ini
[botlog-drive]
type = drive
scope = drive.file
# Personal client_id, client_secret and OAuth token supplied through rclone config.

[botlog-crypt]
type = crypt
remote = botlog-drive:botlog-backups
filename_encryption = standard
directory_name_encryption = true
# Set encryption password and salt through rclone config, never in this example.
```

Create the remote folder, then verify quota:

```text
rclone --config /etc/botlog/rclone.conf mkdir botlog-crypt:
rclone --config /etc/botlog/rclone.conf about botlog-drive: --json
```

The CLI validates the actual remote types, personal OAuth client, encryption
settings, folder and quota. Use restricted file permissions for this setup;
unlocking a password-protected rclone configuration is not supported by this
CLI, which clears ambient rclone environment overrides. Rclone's obscured configuration values
are not a substitute for file permissions.

Set up two checks on [Healthchecks.io](https://healthchecks.io/): backup every
30 minutes with 15 minutes grace, and weekly verification with 30 minutes grace
at the scheduled verification time. Connect its Discord integration to a private
channel so a powered-off VPS still causes an alert. Healthchecks also receives an
explicit failure signal when a running job fails, so a second webhook from the
operator is unnecessary. The Hobbyist plan currently covers these two checks
without payment. Alternatively, connect the dedicated private webhook through a
Healthchecks **Webhook** integration. Set both up/down requests to POST to that
webhook, add `Content-Type: application/json`, and use JSON bodies such as
`{"content":"Botlog backup monitor DOWN: $NAME ($STATUS)","allowed_mentions":{"parse":[]}}`
and the equivalent recovery message. Assign only the intended backup checks.
Healthchecks stores the webhook credential so it can deliver alerts independently
of the database host; keep it out of repository files and screenshots. Existing
installations may retain `discordWebhookFile` as an optional secondary delivery
path, but the example deliberately omits it.
The program sends the backup heartbeat only after verified upload and retention;
the verify heartbeat follows a successful downloaded restore. It sends no raw
logs to either service.

### Send live database alerts to the dev Discord server

Database alert destinations are independent of the bot's service-health alert
channel. To collect both in one private dev-server channel:

1. Create a Discord integration in Healthchecks for that dev-server channel.
2. Assign it to the **live backup and live verification checks**, including
   failure, missed-run, and recovery notifications. Give the checks names that
   identify Live so their notices remain distinct from Dev.
3. Remove the old live-server integration from those two checks after verifying
   the replacement. Keep their ping URLs, schedules, and live database settings.
4. If the live operator configuration uses the optional `discordWebhookFile`,
   replace the URL in that private file with a webhook for the dev channel, or
   omit the option to use Healthchecks alone. Never commit webhook URLs.

Healthchecks delivery does not require the live bot to be in the dev server.
The bot's `OPERATOR_ALERT_WEBHOOK_URL` and `OPERATOR_ALERT_CHANNEL_ID` settings do
not redirect these external notifications. Validate the new integration with a
test notification and confirm it arrives in the intended dev channel before
removing the previous destination. These account and live configuration changes
require the operator's approved rollout; no backup or restore needs to run just
to change the notification destination.

Keep copies of the encryption password/salt, private configuration, OAuth
recovery details, image archives, release manifests and operator access in a
password manager or offline recovery kit independent of this VPS and Drive
encryption. Do not place the only decryption key inside its encrypted archive.

## Backup, status and restore commands

Ubuntu examples (run from the checkout):

```text
node scripts/database.cjs check /etc/botlog/database-production.json production
node scripts/database.cjs backup /etc/botlog/database-production.json production
node scripts/database.cjs status /etc/botlog/database-production.json production
node scripts/database.cjs verify /etc/botlog/database-production.json production
node scripts/database.cjs restore /etc/botlog/database-production.json production --backup=BACKUP_ID --approved-restore
```

On Windows the same CLI accepts private Windows paths:

```powershell
node scripts/database.cjs check C:/private/botlog-production/database.json production
node scripts/database.cjs backup C:/private/botlog-production/database.json production
node scripts/database.cjs status C:/private/botlog-production/database.json production
node scripts/database.cjs verify C:/private/botlog-production/database.json production
node scripts/database.cjs restore C:/private/botlog-production/database.json production --backup=BACKUP_ID --approved-restore
```

`check` validates read access, running container identity, version, storage and
transport configuration. It does not establish complete rollout readiness.
`status` reports latest attempt, latest uploaded **snapshot** age, a stale flag
after 45 minutes, and `healthy24Hours` from consecutive completed uploads.
`healthy24Hours` is an informational history metric, not a mandatory cutover gate.
It does not prove that a scheduler, rather than an operator, triggered a backup.
`verify` and `restore` select the newest completed remote backup unless given
`--backup=ID`. Both download and decrypt it, validate the marker, manifest, size
and checksum, and restore it in a fresh, isolated volume using the selected
image. Restore cleans archive objects only inside that newly created target,
allowing Neon archives that explicitly recreate `public`. Ownership, schema
access, existing-object grants and future-object defaults are reestablished.
A missing/pending/unfinished
migration, unreadable application table or unvalidated constraint fails the test.
Every table is read into ordered row hashes and every sequence is inspected;
the report records a hash and counts rather than private rows.

`verify` deletes only its own random labeled container and volume. `restore`
stops/removes its temporary container and retains the successfully restored
volume, reporting its exact name. It never connects to or overwrites live
PostgreSQL. Failed restores remove their own scratch resources. Promotion is a
separate operation below. Both write a private `verify-status.json` report.
Operations have a 20-minute overall budget and individual child-command limits;
measure representative data early. If the workload exceeds these limits, review
the limits and capacity before deployment rather than treating the two-hour RTO
as demonstrated. `peakNodeRssBytes` covers the operator; `postgresPeakBytes`
covers the isolated restore when the kernel exposes a cgroup peak counter.

A `--keep` backup is protected permanently. Add existing IDs to
`protectedBackups` to protect earlier points. To release a `--keep` point, edit
both private local/remote manifest and completion marker consistently after
review, or retain it until a separately approved manual deletion; the CLI does
not silently release protected backups. Scheduled retention permanently deletes
only the three known artifacts of expired completed backup IDs under the
selected encrypted environment directory; it does not empty Drive trash or
delete unrelated files. Unmarked partial uploads are ignored and require manual
inspection/cleanup. Local partial archives are retained for diagnosis.

## Schedule on Ubuntu

Install the four files from `docker/scheduling` into `/etc/systemd/system`.
Review `User`, `WorkingDirectory`, absolute Node/checkout/config paths and ensure
the dedicated account can read the selected environment's private configuration.
A legacy paired `releaseManifest` still requires access to both entries. Use its
private rclone configuration, not root's ambient config.

```text
sudo systemd-analyze verify /etc/systemd/system/botlog-backup.service /etc/systemd/system/botlog-backup.timer /etc/systemd/system/botlog-verify.service /etc/systemd/system/botlog-verify.timer
sudo systemctl daemon-reload
sudo systemctl enable --now botlog-backup.timer botlog-verify.timer
systemctl list-timers botlog-backup.timer botlog-verify.timer
sudo systemctl start botlog-backup.service
journalctl -u botlog-backup.service --since today
```

Backup runs at :00 and :30 UTC. Verification runs Sunday 03:20 UTC (11:20 in
Asia/Manila). Persistent timers catch up after downtime; they do not recreate
snapshots for the missed period. There is one shared operation lock per backup
directory. If a long verification overlaps a backup, the backup refuses and
alerts; provision enough capacity to avoid that condition. The systemd jobs
have a 25-minute hard stop to bound a hung command.

## Schedule on Windows

Review then run the installer as the Windows user running Docker Desktop:

```powershell
./docker/scheduling/register-windows-tasks.ps1 -Checkout C:/path/to/botlog -Config C:/private/botlog-production/database.json -Environment production
Start-ScheduledTask -TaskName Botlog-production-Backup
Get-ScheduledTaskInfo -TaskName Botlog-production-Backup
Get-ScheduledTaskInfo -TaskName Botlog-production-Verify
```

The installer registers two tasks; it does not start an export or restore.
Backup repeats every 30 minutes starting at the next half-hour boundary. Weekly
verification runs Sunday at 11:20 in the Windows host's timezone; use
Asia/Manila or adjust the trigger to the matching time. Tasks run in the current
user's interactive session without storing their account password. The user
does not see a console: `run-hidden.vbs` uses Windows Script Host to launch Node
hidden, wait for completion, and return its exit code to Task Scheduler. This
requires Windows Script Host with VBScript support; if it is unavailable, the
task fails rather than falling back to a visible terminal. Existing Node wrappers
continue writing their private logs and result files. Setting a task's `Hidden`
flag alone does not hide its console.

The user must be signed in, Docker Desktop must be running, and the computer must stay
awake. Missed tasks start when available; network/host outages are reported by
the external monitor. Windows PC hosting uses this interactive-session model;
Ubuntu remains an option for a future unattended host.

Only Live needs automatic jobs on the current PC. Dev backups and restore checks
can be run manually. Disable both installed Dev tasks (substitute their actual
names if a rehearsal used a different prefix):

```powershell
Disable-ScheduledTask -TaskName Botlog-DevRehearsal-1e11ead8-Backup
Disable-ScheduledTask -TaskName Botlog-DevRehearsal-1e11ead8-Verify
```

Disabling a task prevents future runs; let any running job finish. Pause both
matching Dev checks in Healthchecks so intentional inactivity does not cause
missed-run alerts. Keep Live's backup and restore-check tasks and monitors enabled.
Existing Dev backups, configuration, and manual commands remain available.
An actual manual Dev job sends its usual heartbeat and can resume its paused
check; pause that check again after the manual job finishes if scheduling remains
disabled.

Before relying on either platform, test one successful run, failure notification,
missed-run alert, and reboot/catch-up under the intended execution account.
Pause the external monitor deliberately during an approved maintenance window,
then unpause it after recovery; never feed artificial success pings.

### Temporary Windows PC hosting

Treat Windows as the production host while Live runs on the PC. Its startup and
backup recovery checks are required before the database switch. A successful
Windows test does not validate a later Ubuntu host.

Keep the PC plugged in, disable automatic sleep/hibernation while plugged in,
and enable Docker Desktop's start-at-sign-in setting. Locking the screen is fine;
signing out ends the interactive session required by these tasks. The PC must
stay connected to the internet for the bot, uploads and monitoring. A powered-off
PC cannot produce backups; an external missed-run alert reports that outage.

Use the normal Compose restart policies (`unless-stopped`). If a disposable
rehearsal was created with `docker run`, inspect its actual restart policy; it
does not inherit the Compose overlay. Stop an old rehearsal bot before starting
another instance with the same Discord identity. Keep PostgreSQL unpublished
and dashboards bound to loopback.

Before a planned restart, confirm no backup or restore is running and record the
latest uploaded snapshot. Obtain approval before interrupting Live. After Windows
starts, sign in, wait for Docker Desktop, and inspect the selected environment:

```powershell
(Get-CimInstance Win32_OperatingSystem).LastBootUpTime
docker ps --format '{{.Names}}|{{.Status}}|{{.Ports}}'
Get-ScheduledTask -TaskName Botlog-production-Backup
Get-ScheduledTaskInfo -TaskName Botlog-production-Backup
node scripts/database.cjs status C:/private/botlog-production/database.json production
```

Expect PostgreSQL readiness, successful dashboard migration checks, and exactly
one intended bot instance. Confirm an automatically scheduled upload and its
Healthchecks recovery notification, then the required three consecutive scheduled
successes. A manually started task verifies its action but does not count as an
automatically scheduled cycle. Check missed-run catch-up after the host becomes
available; catch-up does not fill the outage with historical snapshots.

An abrupt restart during a job can preserve `operator.lock`. Scheduled retries
then refuse to overlap it and monitoring remains unhealthy. Do not delete a lock
merely because it is old. Inspect its host, PID and start time, the current boot
time, Task Scheduler, and any restore containers before intervening. A lock from
the same host that predates a confirmed reboot belongs to an interrupted job.
After confirming no operation remains, preserve that exact file under a different
name in the same private directory and retry the task. Retain incomplete backups
and labeled restore resources for inspection; do not broadly delete them.

Prepare Live's credentials and operator configuration separately from Dev. Give
Live separate backup and verification checks; a successful Dev heartbeat is not
evidence of Live backup health. Do not install a Live backup task until the actual
Live database and its monitoring are configured. Preserve the Neon rollback
configuration and add the new Live credentials to the independent recovery kit
before cutover. PostgreSQL backups still do not include Redis or `bot_data`.

Measure the full scheduled job duration, including remote inventory and retention.
The 11:20 verification slot leaves 20 minutes for the 11:00 backup and 10 minutes
for verification before the 11:30 backup. It is suitable only when measured jobs
fit those windows with margin. Remote inventory can become slower as retained
backup counts grow. If jobs no longer fit, review the workflow before cutover;
do not silently skip a half-hour backup or shorten retention. The shared lock
still refuses overlapping jobs and reports failure.

Remote inventory downloads only `BACKUP_ID/complete.json` markers in a single
transfer with four concurrent workers. It validates each marker's environment,
backup ID and metadata before using it. Archives are not downloaded during
inventory. An incomplete backup without a completion marker is ignored; a
transport error or invalid marker aborts the operation. Temporary marker files
are removed afterward. This keeps inventory from launching two serial rclone
processes for every retained backup as the history grows.

## Migrate from Neon without losing data

Do not combine the host move with an application/schema upgrade. Use the
matching deployed release's migrations and image. Rehearse legacy schema
cutovers separately using the README's existing approved workflow.

Create a private source env file containing exactly these six assignments:

```ini
PGHOST=REVIEWED_DIRECT_ENDPOINT.ap-southeast-1.aws.neon.tech
PGDATABASE=neondb
PGUSER=neondb_owner
PGPASSWORD=PRIVATE_SOURCE_PASSWORD
PGPORT=5432
PGSSLMODE=require
```

The source host must match the existing development/production policy in the
deployment script. Pooler endpoints, alternate databases, shell overrides and
non-TLS connections are rejected. The export runs as an ephemeral container;
passwords are supplied through the private env file, never command-line URLs.

Inventory, which makes read-only database queries but exports no rows:

```text
node scripts/database.cjs check /etc/botlog/database-production.json production --source-env-file=/etc/botlog/neon-source.env
```

Review its version, schemas, extensions, size, unfinished migrations and client
count. Client count alone cannot establish that writers are stopped. This CLI
exports only `public`; stop and extend the reviewed export if any application
objects depend on other schemas. A trial restore must succeed without importing
Neon roles. Plan required disk from database size as well as compressed size.

After explicit authorization for the source export:

```text
node scripts/database.cjs backup /etc/botlog/database-production.json production --source-env-file=/etc/botlog/neon-source.env --approved-source-export --keep
node scripts/database.cjs verify /etc/botlog/database-production.json production --backup=BACKUP_ID
```

For a quiescent source, compute its schema/data integrity summary:

```text
node scripts/database.cjs check /etc/botlog/database-production.json production --source-env-file=/etc/botlog/neon-source.env --compare-quiescent --writers-stopped
```

Compare its `integrity` object with the `verify` or `restore` report for that
exact final backup. The four values must match: normalized schema SHA-256,
data-manifest SHA-256, table count and sequence count. Dump patch-version comments
and random restriction keys are normalized; schema differences are not ignored.
Use the same client release for both schema dumps, as the CLI does with the
pinned image: compatible PostgreSQL client patch releases can still render DDL
differently. Do not ignore an unexplained schema mismatch.
The underlying `scripts/postgres-recovery-check.sql` compares every public table's
count/ordered row hashes and sequence state. Source writers must stay stopped
from final export through comparison to make this meaningful. This acknowledgement
does not prove that writers stopped. Rehearse representative read/write transactions
as `botlog_app`, with rollback. Never paste real row manifests into issues.

Production cutover gates:

1. A successful **remote download and restore**, working immediate and missed-run
   alerts, measured storage/memory/time, and at least three consecutive successful
   automatically scheduled backups at the configured interval. Confirm scheduler
   history as well as uploaded-snapshot freshness; rapid manual backups do not
   establish scheduling. A longer 24-hour soak is an optional operator policy.
   The final source export is still required; rehearsal backups do not protect
   later source changes.
2. Preserve the source Neon database, previous manifest/images, credentials and
   coordinated Redis/bot-file backup described below.
3. Obtain approval for the maintenance window. Stop all manual/PM2/container bot
   instances, dashboard processes and any other database writers on every host.
   `deployment.cjs writers-stop` stops only the selected Compose bot/dashboard;
   it cannot stop legacy processes or prove other clients are absent.
4. Take a final `--keep` Neon export, compare the quiescent source, and restore
   that exact backup ID with `--approved-restore`.
5. Stop the destination stack through the approved deployment command. Set the
   release database's `volume` to the returned restored-volume name. Validate
   both release configurations and start the reviewed pair with the commands
   below. Never run the old bot simultaneously.
6. Validate dashboard access, API/database health, representative application reads
   and one approved write; run a local-source backup and verify its upload before
   ending maintenance. Full Discord command regression, real-user interaction
   dispatch and music/audio testing belong to application release QA and do not
   block a database-only move with an unchanged application release.

Verify reboot/startup behavior, backup scheduling and replacement-host recovery
on the actual production host. For the planned Ubuntu VPS, Windows reboot and
Docker Desktop catch-up tests are optional development checks. If Windows is
chosen as a production database host instead, validate that host's reboot,
interactive login and Docker Desktop availability before cutover.

Approved destination commands:

```text
node scripts/deployment.cjs writers-stop /etc/botlog/releases.json production --approved-production-action
node scripts/deployment.cjs stop /etc/botlog/releases.json production --approved-production-action
node scripts/deployment.cjs check /etc/botlog/releases.json production
node scripts/deployment.cjs up /etc/botlog/releases.json production --approved-start --approved-production-action
node scripts/database.cjs backup /etc/botlog/database-production.json production
```

The first two commands are for their respective approved steps, not a command
sequence to run blindly. The old PostgreSQL volume is retained after changing
the manifest's volume. Before accepting destination writes, rollback can restore
the Neon mode/private dashboard URL and previous release. After accepting writes,
switching back requires a reverse transfer/reconciliation; do not discard new
balances or settings by reconnecting to the old source.

## Database failure and complete host recovery

For corruption or accidental deletion: stop writers, preserve the damaged volume
and manifest, choose an earlier completed backup and run `restore`. Inspect its
private verification report and test it before promoting the returned volume.
Production replacement requires approval and a preserved recovery copy. The CLI
has no destructive in-place restore mode. A newer app can require migrations
absent from an older backup; restore using its compatible release first, then
follow the approved migration workflow. Never fake migration history to bypass
the startup gate.

For a lost VPS:

1. Provision the replacement Ubuntu host and install Docker/Compose, Node.js 22
   and rclone. Recover reviewed source/tooling and pinned images.
2. Recover private configuration and encryption keys from the independent kit.
   Reauthorize Google OAuth if necessary. Restore owner-only permissions and
   ensure image major and release/migrations match the chosen backup.
3. Create the empty backup directory. `restore` needs neither a live database
   container nor `database-up`; it downloads and builds its own isolated target.
4. Restore the exact completed database backup, record time and resource use,
   and select its volume in the reviewed manifest.
5. Restore Redis and `bot_data` from a coordinated recovery point. Review their
   consistency with the chosen database snapshot before resuming workers.
6. Validate configuration, start one reviewed bot/dashboard pair after approval,
   perform functional checks, then reinstall timers and confirm new uploads,
   external heartbeats and the next isolated restore.

### Redis and bot files

PostgreSQL archives do not include Redis persistence or the bot's mutable files.
Before cutover and each release, stop bot/dashboard writers and stop the stack
cleanly so Redis flushes AOF. Inventory the actual selected environment's
`bot_data`, `redis_data` and PostgreSQL volume names privately. Use the reviewed
PostgreSQL image as an offline tar utility; mount source volumes read-only and
write archives into a private directory, then upload through the crypt remote.

Example after verifying the names and stopping the stack (replace IMAGE_ID and
the absolute recovery directory):

```text
docker run --rm --network none --entrypoint tar --mount type=volume,source=botlog-production_bot_data,target=/state,readonly --mount type=bind,source=/private/recovery,target=/backup IMAGE_ID -C /state -czf /backup/bot_data.tgz .
docker run --rm --network none --entrypoint tar --mount type=volume,source=botlog-production_redis_data,target=/state,readonly --mount type=bind,source=/private/recovery,target=/backup IMAGE_ID -C /state -czf /backup/redis_data.tgz .
rclone --config /etc/botlog/rclone.conf copy /private/recovery botlog-crypt:production-release-state/REVIEWED_RELEASE_ID
```

On Windows use absolute `C:/private/...` bind paths and the `desktop-linux`
context. Record the release, DB backup ID, manifest volume names, checksums and
stop time with the archives. Verify downloads/checksums before calling this a
recovery point. To restore, create fresh environment-scoped named volumes and
extract each verified archive with `tar -C /state -xzf /backup/FILE.tgz`, mounting
the fresh target writable. Never extract over an occupied volume. Retain the
previous volumes and review the Compose volume mapping before the approved
start. These are coordinated release recovery points, **not** automated
half-hourly Redis/file backups. More recent PostgreSQL restoration may require
state reconciliation; do not claim whole-bot recovery from database backups alone.

## Troubleshooting and upgrades

- **Failed/stale backup:** check `status`, scheduler exit code, Docker Desktop or
  daemon availability, permissions, reserve disk and `rclone about`. The CLI
  deliberately suppresses raw child errors. Inspect tools privately and never
  publish resolved Compose config, OAuth dumps or database connection strings.
- **OAuth/quota:** reauthorize the same personal client and confirm a real upload
  plus download. Recover quota by reviewing known expired backup IDs; never empty
  unrelated Drive trash. Full quota and token failure trigger alerts, not success.
- **Lock after crash:** inspect the lock's host/PID/start time, scheduler and Docker
  restore resources. Confirm no operation remains before manually removing only
  that lock. Do not automate stale-lock deletion based solely on age.
- **Interrupted dump/upload:** no completion marker means it is not restorable by
  the CLI. Inspect and remove only that known partial local/remote directory;
  preserve the last successful snapshots. Retry after correcting the cause.
- **Restore timeout/failure:** inspect only the newly labeled restore resources.
  Abrupt host termination can leave them behind; verify their generated labels
  and names before removing them. Never use broad Docker prune or volume removal.
- **Credentials:** editing an env file does not rotate passwords in an initialized
  volume. Stop writers, use a private administrator psql session to change the
  actual roles, update both private files/dashboard URL, test access and back up
  the recovery kit. Changing image init scripts also does not change an existing
  cluster. Restored volumes use the current credential file's freshly initialized
  roles, not the old backup's provider roles or passwords.
- **Minor PostgreSQL updates:** restore a representative backup with the new
  pinned image, verify the complete workflow and retain the prior image/volume
  before approving replacement.
- **Major PostgreSQL updates:** use a separately planned dump/restore or pg_upgrade
  rehearsal. Never change `major` or mount an older cluster into a newer server.
- **Performance:** logical dumps read the whole database. Watch CPU, memory,
  application latency, image/database disk, upload duration and quota. If backup
  plus upload approaches 30 minutes or restore testing exceeds its budget, the
  one-hour objective is at risk and capacity/strategy must be reviewed.

## Verification evidence and remaining acceptance

Run focused unit tests with `node --test scripts/database.test.cjs
scripts/bbc22-deployment.test.cjs`. Run the native synthetic rehearsal with
`node scripts/postgres-recovery-rehearsal.cjs` (PostgreSQL binaries required;
`BOTLOG_POSTGRES_BIN` selects their directory).

The Docker rehearsal is explicitly disposable and offline:

```text
node scripts/database-docker-rehearsal.cjs postgres@sha256:ALREADY_LOCAL_REVIEWED_PG15_DIGEST
```

It builds the init image, applies migrations to synthetic data, checks future
object grants and role isolation, and exercises the actual fresh-volume restore.
It removes only its own labeled resources. It does not connect to Google Drive,
Neon, Discord, or an existing application container.

Implementation checks are not evidence of production migration, real Drive
recoverability, target-host scheduler catch-up, working alerts, successful
scheduled cycles, or representative recovery capacity. Record those operator gates
privately before approving cutover. Keep source data and previous recovery
points until the new deployment and its rollback policy are explicitly accepted.

On 2026-12-03 the synthetic Docker rehearsal verified matching schema, all 33
tables and 11 sequences, role isolation, both Compose configurations and the
production backup/restore path through an offline transport adapter. A 73 KB
archive backed up in about 3.5 seconds and restored/verified in about 22 seconds,
with roughly 88 MiB peak PostgreSQL memory. These small-fixture measurements
do not establish real-data capacity or the production recovery-time target.

The separate Dev rehearsal on 2026-12-03 exported the existing Neon source
read-only (22 tables, 10 sequences), preserved its exact restored copy, and
applied the current migrations only to another disposable copy. A real encrypted
Drive upload, download and fresh-volume restore verified all 33 upgraded tables
and 11 sequences. The 126,834-byte archive uploaded and verified in about
39 seconds; the downloaded restore took about 15 seconds with about 101 MiB
peak PostgreSQL memory. The restricted application startup/gateway smoke check
passed with Discord writes blocked; functional commands and audio were not
tested. The source Neon database and Live deployment were unchanged.

These results do not waive the rollout gates: complete an independent recovery
kit, resolve OAuth Testing status, verify the destination Ubuntu scheduler and
replacement-host recovery, and verify three consecutive automatically scheduled
backup cycles before approving cutover. A 24-hour history is optional. Windows
scheduling requires the signed-in Docker Desktop session; configured catch-up
is not evidence of an actual reboot test. Local Dev rehearsal tasks use protected,
explicitly Dev-scoped operator files rather than a fabricated Live release manifest.

Keep the tested retention policy, archive format, weekly restore job and existing
image archive. The image archive remains a recovery source for reviewed local
images until they are available from another verified source. Repeat the focused
regression checks after relevant changes; repeated manual synthetic rehearsals
are unnecessary after a pass unless a change or failure justifies them.
