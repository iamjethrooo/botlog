# BBC-22 — Windows deployment and recovery

Status: **In Progress**, 16 October 2026, Asia/Manila. This is a prepared
deployment procedure, not approval or evidence of production cutover. No
application behavior, existing Dockerfile/Compose defaults or local npm workflow
was changed. BBC-15, BBC-20 and BBC-21 evidence is reused; music remains BBC-27.

Continuation on the same date: the owner approved separating only the two
development `NEXTAUTH_SECRET` assignments. That change is complete, with matching
development values, a distinct unchanged production value and an owner-only
Windows DPAPI recovery copy. No services were restarted. The 16 passing tests and
the completed runtime rehearsal were not repeated. Current prerequisite evidence
is in `docs/bbc22-continuation-evidence.json`; the preserved known-good image
baseline is in `docs/bbc22-rollback-baseline.json`. Image switching and SQL restore
remain outstanding for the reasons recorded below.

## Environment boundary

| Resource | Development Docker | Prepared production Docker | Current manual production |
| --- | --- | --- | --- |
| Project/network | `botlog-development` / own default network | `botlog-production` / own default network | PM2 bot and Next in sibling `botlog` checkout |
| Dashboard | `127.0.0.1:3001` | `127.0.0.1:3000` | Next dev PID 44908, `::`:3000; unchanged |
| Discord app/guild suffixes | 9847 / 5818 | 8394 / 3306 | Same production identity; must stop the manual bot before any approved Docker cutover |
| Neon project/main branch | Botlog Dev / br-tiny-mud-a1qshvu6 | Better Botlog / br-spring-fire-a1rqv84a | Existing production target; no migration/import needed |
| Neon endpoint | ep-holy-bird-a17gcbdc | ep-summer-hill-a15mzind | Existing target unchanged |
| Database/role | neondb / neondb_owner in development project | neondb / neondb_owner in separate production project | Owner-capable roles; separate project scope, not least privilege |
| Redis | own `redis_data`, DB 0 | own `redis_data`, DB 0 | Historical shared WSL Redis storage, production DB 0/development DB 1 |
| Mutable topics | own `bot_data` | own `bot_data` | Existing checkout file; no automatic import |
| Credentials | separate private bot/dashboard files; development auth secret now separated with approval | separate private bot/dashboard files | Production files untouched |

Compose scopes both volume names with the project name. Neither Redis nor bot
publishes a port. Neither environment mounts checkout files. Different logical
Redis DB numbers on the old server do **not** isolate its storage or backups.
The Docker workflow uses independent Redis processes and volumes instead.

The first pass found a shared auth secret. Following explicit owner approval,
only `NEXTAUTH_SECRET` in this checkout's root and dashboard `.env` files was
replaced with one fresh matching development value. Re-reading all four files
confirms separate development/production secrets and agreement within each
checkout. Both production files and every byte outside the two development
assignments were preserved. No secret was printed, no database/session record
was modified and no service was restarted. A secret change can invalidate
development OAuth/CSRF cookies or in-flight login flows; it does not itself delete
database-backed sessions. The encrypted originals are at the recovery directory
recorded in the continuation evidence. DPAPI decryption requires the same Windows
user. A later rollback must restore only the approved assignments and preserve
subsequent unrelated edits. Production credentials were not rotated.

Existing `npm run dev` still copies
only this checkout's root `.env` to this checkout's dashboard. Keep that root file
development-only; never copy production config into it. The legacy npm command
does not gain the Docker guard automatically.

BBC-15's latest amendment also records inconsistent production-checkout shadow
settings (root has its separate branch, dashboard has the previous development
shadow). No shadow URL is allowed in Docker runtime inputs. No migration or shadow
operation is part of deployment; resolve direct/shadow tooling under separate
approval before any future schema work.

## Prepare a reviewed release

Use Windows Docker Desktop in Linux container mode, Engine 28+ and Compose 2.30+
(verified Engine 29.8.2 / Compose 5.6.0). The release overlay also uses Compose's
`!reset` to remove build definitions. Keep private inputs outside the checkout,
protected with Windows permissions. Copy the existing `docker/bot.env.example`
and `docker/dashboard.env.example` templates, supply only their listed keys, then
copy `docker/releases.example.json` to a protected private release manifest.
No script generates these files from production secrets.

The existing checkout env files are not reviewed release inputs: both lack the
legacy `DISCORD_BOT_TOKEN` assignment required by the dashboard runtime template.
Private release files must supply both API token keys with the intended verified
bot token. This is configuration preparation, not a reason to reset a Discord
token or edit the manual production env. Filled release inputs/manifests have not
been prepared or certified, and no production secrets were copied into development.

Both manifest entries are required even when operating only one environment.
Supply the exact reviewed local SHA-256 **image IDs**, including Redis. Record
the corresponding reviewed source revision/patch and build inputs separately;
the current uncommitted work is not a release. Runtime images must already exist
on Docker Desktop. Keep the previous manifest, images and an offline image export.
The example uses the existing images' public build value `https://discord.com/`;
if changing the public invite URL, review/rebuild the dashboard separately and
keep its build value and manifest value identical. Do not put credentials in
image tags, build args, the manifest or these docs.

```powershell
# Read-only local identity/config validation; does not start services.
node scripts/deployment.cjs check C:/private/botlog/releases.json development
docker image inspect botlog-bbc21-bot:verify --format '{{.Id}}'
docker image inspect botlog-bbc21-dashboard:verify --format '{{.Id}}'
docker image inspect redis:7.4-bookworm --format '{{.Id}}'
# Export the reviewed IDs, after assigning these three non-secret variables.
docker image save --output C:/private/botlog/images-reviewed.tar $botImage $dashboardImage $redisImage
```

The guard pins BBC-15's reviewed app/guild/Neon identities, rejects missing,
duplicate, shared or unexpected config, checks token ID prefixes and agreement
between bot/API tokens, and refuses shared database passwords/OAuth/auth secrets.
It validates effective Compose networks, volumes, loopback ports and image IDs.
Shell Compose/Docker overrides and implicit checkout `.env` loading are excluded;
on Windows the command explicitly selects Docker Desktop's `desktop-linux` context.
`check` is static: it does not authenticate tokens, check channel ownership,
certify live env overrides, inspect other bot sessions, or test writable data.
Reuse the recorded BBC-21 development identity/channel checks; repeat a bounded
read-only identity check if credentials or guild membership change.

The operator boundary is `scripts/deployment.cjs` plus the release overlay.
Direct Compose commands and the legacy npm workflow can bypass it. Use the
guarded command for deployment. Review permissions on private files to avoid
configuration changing between validation and container creation. Never publish
resolved `docker compose config`, `docker inspect` env or application logs.

## Start, stop, deploy and rollback

Every actual bot start can register Discord commands and modify database data.
Obtain explicit approval first, even for real development resources. The flags
below record prior approval; typing a flag does not constitute approval. Check
that no other process/container is using the same bot token or target port.
Development starts use port 3001, already registered by BBC-20. Read-only portal
inspection confirms production's required
`http://127.0.0.1:3000/api/auth/callback/discord` is absent. The registered localhost
callback is a different URI. Adding only the exact required redirect, retaining
existing registrations, needs separate production-configuration approval. Nothing
was saved in the portal and no production login flow was exercised.

```powershell
# Only after explicit approval for this specific real development startup:
node scripts/deployment.cjs up C:/private/botlog/releases.json development --approved-start
node scripts/deployment.cjs status C:/private/botlog/releases.json development
node scripts/deployment.cjs logs C:/private/botlog/releases.json development
node scripts/deployment.cjs stop C:/private/botlog/releases.json development

# Future approved production deployment only; never executed for BBC-22:
node scripts/deployment.cjs up C:/private/botlog/releases.json production --approved-start --approved-production-action
# Future approved application rollback: same project/volumes/DB, previous image IDs.
node scripts/deployment.cjs up C:/private/botlog/releases-previous.json production --approved-start --approved-production-action
```

`up` uses `--no-build --pull never --wait` and refuses absent local images. A
failure can leave some services running; inspect status and use the explicit
approved recovery plan. Nothing automatically rolls back or rewrites a manifest.
Image replacement retains named volumes and the configured Neon database. It
does not restore old economy records or reset newer activity. Only roll back to
an image independently confirmed compatible with the retained schema/state.
Application rollback never reverses a schema migration. No migration is needed
for BBC-22. Any future migration requires its own SQL/data review and approval.

Do not use `down -v`, volume deletion, prune, reset, `db push`, `migrate dev` or
checkout replacement as deployment/recovery commands. Do not use production to
prove rollback. Git commit/push and production operations remain prohibited here.

The exact previously verified BBC-21 bot/dashboard/Redis images have now been
saved together in a new 679,818,240-byte archive outside this checkout. Its path,
SHA-256 and OCI index/platform/config digests are recorded in
`docs/bbc22-rollback-baseline.json`. These are the same earlier tested artifacts,
not rebuilt images or a newly labelled version. Docker Desktop reports OCI index
IDs; archive verification followed those indices to Linux/amd64 manifests and
configs rather than confusing config hashes with image IDs. The archive remains
on this PC; it is not an independent off-device backup or a load rehearsal.

This establishes a preserved known-good baseline for a subsequent release. A
meaningful two-version rollback still needs a distinct compatible reviewed
counterpart. Only one verified application version exists locally; older build
records/container references do not provide another runnable known-good image.
Do not build the historical failed Docker attempt or create an artificial version
just to claim a downgrade test passed.

Read-only launcher inventory identifies PM2 process **0**, PID **58336**, running
`C:/Users/estan/Documents/git/botlog/packages/bot/dist/index.js`, cwd its bot
workspace. PID **58764**, previously labelled the bot in the first pass, is the
`concurrently` launcher. Dashboard PID **44908** is `next dev`, listening on `::`
port 3000. No production `.next/BUILD_ID` exists, so `next start` is not an accurate
manual-deployment rollback command. The existing launcher and PM2 service were
not changed. After a separately approved cutover/failure plan, the recovery shapes
are `pm2 restart 0` and, from the production dashboard workspace, `npm run dev --
--port 3000`. Do not run them now, rebuild the old bot, use `--update-env`, or run
the root dev script as an incidental rollback. Reverify IDs before any future
approved stop; the dashboard stop/control and final write-pause window still need
owner agreement. Starting Docker while the manual bot runs would duplicate the
production bot identity.

The compiled ready listener's retained production topic file is
`C:/Users/estan/Documents/git/botlog/packages/bot/src/resources/other/topics.txt`.
It currently exists and is **empty**. Preserve that exhausted state in any later
approved transfer; a fresh volume must not silently reseed sample topics. No file
was copied or modified during this inspection.

## Backup and recovery

Volumes are not backups. For a consistent snapshot of Redis and topics, stop
**all** writers, then Redis, using the guarded project stop. Production stop and
copying its state require explicit approval and a defined downtime window.
Record project, source volume names, image IDs, time, checksums and ownership.
Use a new empty protected backup directory; never overwrite a prior backup.

The rehearsed archive command shape is below. Assign `$project`, `$botImage`,
`$backup` (absolute new empty directory) and a unique `$helper` only after source
identity and approval checks. Both source volumes are read-only. Root plus
`DAC_OVERRIDE` is needed to read Redis-owned private files; the helper has no
network and its root filesystem is read-only. Keep its exit status and require 0.

```powershell
docker run --name $helper --network none --read-only --cap-drop ALL --cap-add DAC_OVERRIDE --security-opt no-new-privileges --user 0 `
  --mount "type=volume,source=$($project)_bot_data,target=/topics,readonly" `
  --mount "type=volume,source=$($project)_redis_data,target=/redis,readonly" `
  --mount "type=bind,source=$backup,target=/backup" --entrypoint sh $botImage -ceu `
  'tar -C /topics -cpf /backup/topics.tar .; tar -C /redis -cpf /backup/redis.tar .'
if ($LASTEXITCODE -ne 0) { throw 'Archive failed; retain originals and investigate' }
Get-FileHash -Algorithm SHA256 -LiteralPath "$backup/topics.tar", "$backup/redis.tar"
```

Recovery must target fresh, empty, separately named volumes with all destination
containers stopped. Verify archive hashes first. Create the new volumes only
after confirming those names do not exist; Docker's `volume create` itself does
not reject an existing name. A recovery helper mounts the backup read-only and
the new volumes writable, and runs this exact fail-before-extract sequence:

```sh
test -z "$(ls -A /topics)"
test -z "$(ls -A /redis)"
tar -C /topics -xpf /backup/topics.tar
tar -C /redis -xpf /backup/redis.tar
```

Run the restore helper as root with its default capabilities to retain UID/GID
and permissions. Then start the isolated destination with the same compatible
image/Redis ID; validate topic bytes and expected Redis values before switching
any retained service to recovered volumes. Preserve originals and the backup.
Do not overwrite production volumes as an experiment. `scripts/bbc22-rehearsal.cjs`
contains the complete disposable create/archive/extract/start sequence and
guards against existing test targets. It is a bounded verification tool, not a
general production backup scheduler.

Neon is a separate recovery boundary. Read-only console inspection confirms
Better Botlog production has a **7-day history window**, four existing snapshots
and no snapshot schedule. The latest snapshot shown is labelled
`production at 2026-10-15 17:36:35 UTC (manual)` (16 October, 01:36:35 Manila).
No snapshot, preview or restore action was performed. Production and the Botlog
Dev project report PostgreSQL **15**; installed `pg_dump`/`pg_restore` are **15.14**,
establishing matching major versions. Botlog Dev history retention is one day.
This is configuration evidence, not recovery success. Before actual backup,
verify the intended direct source/destination connections and archive/client
compatibility. Use a protected
`PGSERVICEFILE` with distinct source/disposable-restore service entries so no
password or full URL appears on the command line. The command shapes are:

```powershell
# Future authorized development backup/restore rehearsal only:
pg_dump --dbname=service=botlog-development-direct --format=custom --no-owner --no-acl --file=C:/private/botlog/dev.dump
Get-FileHash -Algorithm SHA256 -LiteralPath C:/private/botlog/dev.dump
pg_restore --list C:/private/botlog/dev.dump
# Explicit DB-write approval and verified empty disposable destination REQUIRED:
pg_restore --dbname=service=botlog-disposable-restore --exit-on-error --single-transaction --no-owner --no-acl C:/private/botlog/dev.dump
```

These SQL commands were **not run**. No approved disposable PostgreSQL target
was found in the reviewed configurations, approvals or two known Neon projects.
Botlog Dev has its retained main branch, the dedicated Prisma shadow
`br-calm-rain-a1kkce5w` / `ep-tiny-dust-a18qpaa2`, and six archived historical
branches. The shadow is approved only for disposable Prisma work, not a restore.
Better Botlog has production, development (`br-shy-bread-a1k3e3z7`, configured as
the live root's shadow), and an archived import branch of unverified purpose.
Archived/empty-looking branches are not approval to discard their contents.
An installed local PostgreSQL 15 service is stopped, with no approved restore
database or supplied connection profile; it was not started. No branch, database,
role or new service was created. The owner must designate an existing separate
disposable destination, confirm its contents/consumers may be discarded and
approve the exact restore/schema writes before rehearsal. Never repurpose the
reserved Prisma shadow implicitly and never
use production as a restore test. A valid rehearsal must compare the source
snapshot and restore: schema/migration ledger and checksums, row counts, IDs and
hashed retained user balances/counters, guild banks, inventory, giveaway and
relationship records, sequence ownership/current values and constraints. Publish
only aggregate/digest results. The old November 2025 dump is not recovery proof.
Do not restore an old backup as application rollback: it can discard new economy
activity. An actual production recovery needs its own write-pause window,
current backup, impact review and explicit approval.

## Windows offline behavior

Docker Desktop must be running in Linux-container mode for services to run.
Enable Desktop sign-in startup if desired; this is not an always-on host or a
guarantee of unattended startup before Windows login. PC sleep, shutdown, power
loss and Docker Desktop downtime take the bot/dashboard offline. Neon remains
external. Named volumes normally survive container recreation/Desktop restart,
but not disk loss, factory reset or volume deletion. Copy verified archives and
image exports to separately protected storage. Runtime env files/release manifests
need a separate protected recovery copy; they are deliberately absent from images.

BBC-21 verified bounded graceful stop and Redis reconnect, so those tests are
reused. `unless-stopped` restarts exited processes when Docker is available;
an explicit operator stop requires an explicit subsequent start. Health failure
alone does not restart a running process. Redis AOF/everysec can lose roughly the
last second after abrupt power loss. Missed Discord interactions and in-memory
collectors are not replayed; no exactly-once guarantee or music continuity is
claimed. Check health/logs and external Neon availability before recovery.

## Verification and outstanding cutover gate

New fixture tests cover the deployment safety boundary. Effective Compose
configuration was rendered for both intended identities using synthetic secrets;
no production container or port was started. The explicitly approved runtime
rehearsal uses fresh `bbc22-a`, `bbc22-b` and `bbc22-restore` projects, ports
3002/3003/3004, synthetic bot/API credentials and BBC-21's read-only development
Neon connection. Both source projects share **read-only development** SQL access:
this is concurrent Docker storage/network proof, not concurrent writable dev/prod
database certification or actual production operation. No gateway/music login.

Reuse BBC-21's 56 passing tests, builds, native assets, real development gateway
startup, signal handling and Redis reconnect evidence without rerunning them.
See `docs/bbc22-runtime-evidence.json` for the additional completed runtime checks.
The first pass added only new files. This continuation changes the runbook and
adds prerequisite/baseline evidence, plus only the two explicitly approved
development auth assignments. Application/deployment code and the existing
uncommitted implementation are preserved. Production files/services remain
unchanged. No Docker containers were started for this continuation.

New results: **16 fixture tests passed**, both intended configurations rendered
and passed the guard, concurrent synthetic Redis/topic values stayed distinct,
recreation retained state, and stopped-volume archives recovered into fresh
volumes. All nine test-service containers ended with exit 0 and zero restarts.
Retained Engine bindings are only 127.0.0.1:3002/3003/3004; bot/Redis publish none.
The first archive helper could not read Redis-owned files; adding only
`DAC_OVERRIDE` with read-only source mounts fixed it. The failed archive/helper
remain alongside the successful snapshots. The latest private archive directory
is located by the user-temp `bbc22-rehearsal-path.txt` pointer. No volume deleted.

Outstanding before Done / safe manual-production replacement:

1. Prepare/review private runtime files and manifests. Development/production
   auth secrets are now separate with approval. The old checkout files are not
   release inputs; populate the template's required API-token alias correctly.
2. Supply a distinct compatible reviewed application version and approve its
   isolated two-version rollback rehearsal against the preserved BBC-21 baseline.
   A baseline archive alone does not prove image switching or schema compatibility.
3. Designate and approve a disposable PostgreSQL restore target and exact DB
   writes, then perform logical backup/restore and integrity checks. Configured
   production retention and matching PostgreSQL major versions are now verified;
   volume recovery and a visible history window do not prove SQL recovery.
4. Approve adding the missing exact production loopback OAuth redirect. The
   production token/guild/two channels are authenticated by GET-only checks and
   the empty retained topic path is verified. PM2 lists no selected database/auth/
   bot-identity overrides; compiled dotenv paths point to the expected checkout.
   Complete in-memory environment values still cannot be certified: the installed
   tooling lacks a process-environment reader. No debugger was attached or extra
   tool installed to close that gap. Review effective inputs at the later approved
   transition. Production URL settings still use their legacy external browser
   origin; the Docker overlay supplies the required loopback origin when deployed.
5. Review a final backup/write-pause window and exact manual PM2/Next stop plan;
   retain its previous checkout/config and restart commands for rollback. Decide
   whether to start Docker Redis fresh (recommended; no music repair/queue import)
   and copy the retained topic file after backup under explicit approval. Never
   copy the old shared Redis dataset containing both environments implicitly.
6. Obtain separate production cutover approval. Only then can replacing the broad
   manual listener with `127.0.0.1:3000` and verifying real concurrent dev/prod be
   performed. No production migration/cutover test is authorized by BBC-22 work.

Keep BBC-22 **In Progress** while these acceptance gaps remain. The next roadmap
issue after Phase 4 is **BBC-23** (Phase 5, depends on completed BBC-20); it is not
started. BBC-19 remains independent Phase 3 backlog. Stop after BBC-22.
