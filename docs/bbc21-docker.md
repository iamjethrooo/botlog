# BBC-21 — Replacement local Docker setup

## Current outcome — completed under revised scope, 16 October 2026

The owner confirmed that music is already broken and is not a current priority.
Functional playback, active music shutdown and external Lavalink integration are
excluded from BBC-21 acceptance unless needed for core startup. This supersedes
the earlier incomplete status below; it does not erase its findings or evidence.
Music repair is deferred to low-priority Phase 6 Backlog
[BBC-27](https://linear.app/botlog/issue/BBC-27/investigate-existing-broken-music-functionality-when-prioritized).
No music code was repaired, refactored or redesigned.

The remaining actual development startup check passed using the already verified
images. No rebuild or previously passing test suite was repeated. Read-only
preflight confirmed the exact BBC-14/15/20 development bot and guild, membership
in only that guild, both channel owners, distinct production identity/database,
enforced read-only development database sessions and zero active giveaways.
The existing PM2 bot was identified in the production checkout and left running.

The actual compiled entrypoint and ready listener then ran in `bbc21-gateway`:

- Real Discord gateway login succeeded, followed by test guild/member/presence/
  role fetches and completed `startupReady` initialization. Bot, dashboard and
  Redis all became healthy, with zero restarts.
- Startup's actual bot HTTP client performed the settings and active-giveaway
  reads through `dashboard:3000`. The core bot health check also verified dashboard
  readiness. Redis used the separate project's `redis:6379` and fresh storage.
- A test-only preload blocked all Discord REST methods except GET; **88 write
  attempts were blocked**. No command registration/overwrite, messages or role
  modifications were sent. PostgreSQL sessions were read-only. Fresh topic state
  was initialized empty with an exclusive write, preventing automatic topic sends
  without replacing any existing topic file or volume.
- The shared external Lavalink was never contacted. The runtime used local
  `127.0.0.1:1`; its expected connection-refused error did not block core readiness.
  This establishes core startup with music unavailable, not functional music.
- After readiness, the actual bot, dashboard and Redis all stopped with exit code
  **0** in **1.31 seconds**, with zero restarts. The production PM2 process remained
  running. No Docker containers remain running; test containers, images, private
  runtime inputs and volumes are retained for review.

The preload adds only a read-only safety boundary and readiness counters to this
test; it does not mock the gateway, bot entrypoint, ready listener or API. Real
command registration and functional command/music workflows were deliberately
not exercised. Existing EMPTY_MODULE diagnostics for helper/placeholder pieces
also appeared without preventing healthy core startup; no unrelated repairs were
made. The real test token was supplied only at runtime from the verified development
configuration. Original env files, credentials, production services and data were
not modified. `scripts/bbc21-dev-startup.cjs` contains the bounded preflight;
`docker/verify-gateway*` are test-only and excluded from image builds.

Redacted evidence is in `docs/bbc21-dev-startup-evidence.json`. The earlier **56
passing tests**, image builds, native assets, Redis/recreation/persistence, environment
handling and browser/network checks are reused as recorded below. Only the new
verification scripts received syntax checks, plus a final `git diff --check`.

**BBC-21's revised acceptance is met.** Production deployment and full concurrent
environment isolation/recovery remain **BBC-22**, the next deployment-path issue;
it was not started. No commits, pushes, deployments or migrations were performed.

## Earlier implementation and verification record

Implementation and isolated Windows verification: 16 October 2026 (Asia/Manila).
The old Docker attempt was never operationally verified. This replaces it; it is
not a migration from a known working image. Existing uncommitted BBC-14/17/18/20
changes are retained. No schema or dependency versions were changed.

## Services and builds

`docker-compose.yml` runs the compiled Sapphire bot, the existing Next dashboard
and its API, and Redis. Neon PostgreSQL and Lavalink stay external. The default
network is private to the Compose project and allows required outbound traffic.
Only dashboard publishes a host port: **127.0.0.1:3000:3000** by default. There is
no bot/Redis publication, host networking, PostgreSQL container, proxy or tunnel.

Both images use Node **22** on Debian Bookworm/glibc. Node 22 is an LTS release
at this verification date ([Node releases](https://nodejs.org/en/about/previous-releases)).
The bot engine declaration now matches the image. Next 12.2.5, Prisma 4.16.2 and
the locked dependency versions remain. All workspace manifests and Sapphire
patches are present before `npm ci`. Native canvas build dependencies are only
in build stages; required shared libraries and fontconfig are in the bot runtime.

Bot builds run TypeScript and copy the Lua scripts into `dist/audio`. Dashboard
builds use the existing `next build`; only its broken legacy ESLint integration
is skipped with `--no-lint` (pre-existing Ajv incompatibility). Type checking still
runs. Both runtime images prune development dependencies and run as `node`, with
Compose's init process forwarding signals. They retain the monorepo's production
dependency layout for reliable resolution; these are relatively large images.

Bot startup runs built `dist/index.js`. The dashboard listener uses the installed
Next production server API with `dev: false` and the completed `.next` build.
It owns the HTTP listener so it can drain requests; Next 12's CLI has no equivalent
SIGTERM drain. No development scripts, install, compilation, Prisma generation,
`db push`, migrations or schema changes run on startup. The unused standalone
output mode was removed because this setup serves the normal production build.

Builds use no credentials or working database. Dashboard server validators receive
non-secret placeholders for one build command; they are not runtime configuration.
`prisma generate` generates code only. Build context allowlisting and explicit env,
key, backup, dump and generated-output exclusions prevent checkout credentials and
local evidence files from entering layers. Scripts and docs are outside the context.
Verification-only Docker files are excluded too.

Credential-free build commands from the repository root:

```powershell
docker build --pull -f packages/bot/Dockerfile -t botlog-bot:local .
docker build --pull -f packages/dashboard/Dockerfile -t botlog-dashboard:local .
```

Only `NEXT_PUBLIC_INVITE_URL` is a build argument. It is public and changing it
requires rebuilding dashboard. Its runtime value must match the build value.

## Runtime configuration

Use Windows Docker Desktop in Linux container mode, Docker Engine 28 or newer,
and Compose 2.30 or newer (`env_file.format: raw`). Verified here with Docker
Desktop 4.95.0, Engine 29.8.2 and Compose 5.6.0. Docker documents the earlier
localhost publication limitation in [port publishing](https://docs.docker.com/engine/network/port-publishing/).

Copy the three `docker/*.env.example` templates to a private location outside the
repository and supply the intended isolated credentials there. `compose.env` holds
only private file paths, the loopback port and the public invite URL. Runtime files
use literal `KEY=value` lines: **do not enclose values in quotes**. Raw env loading
preserves dollar signs and quotes as data rather than interpolating secrets.
Protect filled files with the owner's Windows filesystem permissions. Do not print
resolved Compose configuration or container environment values into shared logs.

Dashboard needs the external Neon main `DATABASE_URL`, auth secret, Discord OAuth
client credentials and the intended Discord bot token. The existing separate
`DISCORD_BOT_TOKEN` API setting is included in the template for legacy callers.
Never supply a shadow URL to these runtime services. The bot needs its Discord
identity/guild, relevant channels and external Lavalink configuration; optional
command integration keys are listed in the template. It needs no database secret.

Compose explicitly overrides internal API and Redis addresses even if a supplied
runtime file contains old localhost/private-IP values:

| Caller | Address |
| --- | --- |
| Browser/OAuth | `http://127.0.0.1:<DASHBOARD_PORT>` (default 3000) |
| Bot and server API | `http://dashboard:3000` |
| NextAuth internal calls | `http://dashboard:3000` |
| Redis | `redis:6379`, logical DB 0, no password on the project network |

The Discord callback registration must exactly match the chosen browser port.
This task did not alter portal registrations or runtime credentials. Missing
runtime files/required settings fail explicitly. The checkout `.env` files are
neither copied into images nor used as implicit service credential files.

For an **already reviewed isolated environment**, the command shape is:

```powershell
docker compose --env-file C:/private/compose.env -p botlog-test config --quiet
docker compose --env-file C:/private/compose.env -p botlog-test build
docker compose --env-file C:/private/compose.env -p botlog-test up -d --wait
docker compose --env-file C:/private/compose.env -p botlog-test logs --tail 50
docker compose --env-file C:/private/compose.env -p botlog-test stop
```

These instructions do not approve starting a second bot with live credentials or
replacing a production process. Production cutover remains separately approved
BBC-22 work; the host's existing port 3000 service was not touched.

## Browser boundary

The production listener rejects unexpected Host headers on every route. API
wrappers also check Host independently and reject foreign/null/malformed Origins,
cross-site Fetch Metadata and browser-shaped requests to the internal service host.
The tRPC API requires `application/json` for POST/mutation requests. Browser calls
remain same-origin and internal bot calls use `dashboard:3000` without Origin or
Fetch Metadata. Forwarded headers do not select trusted hosts/origins.

NextAuth keeps its own CSRF/state/issuer checks and legitimate urlencoded forms.
The only cross-site navigation exception is an Origin-less top-level GET to the
Discord callback; it still goes through NextAuth's OAuth validation. This exception
does not permit cross-site POSTs or ordinary API calls. BBC-25's user/bot/guild
authorization remains deferred: local software and containers sharing this network
must be trusted, and this setup must not be exposed through LAN/public forwarding.

## Assets and mutable state

Lua, `src/resources`, images, the custom font and dashboard public assets remain
available at the paths the existing application expects. The bot's working
directory remains `/app/packages/bot`; fontconfig installs FortuneCookieNF.

`bot_data` holds `/app/packages/bot/data/topics.txt`. The current checkout topic
file seeds a new volume using an exclusive copy. Existing modified **or empty**
files are never replaced on restart/recreation. Topic replacement uses a temporary
file and rename in that same volume. Local checkout runs without `BOT_DATA_DIR`
retain their prior source-file path. Topic consumption still precedes Discord
delivery; this task does not promise exactly-once message delivery.

`redis_data` holds Redis AOF plus its ordinary persistence files. Policy: retain
the new stack's music state across restarts/recreation with `appendonly yes` and
`appendfsync everysec`. A sudden host/power failure can lose the last approximately
one second of acknowledged Redis changes. Audio continuity while the PC/Lavalink
is offline is not guaranteed. Volumes are not backups.

The new stack starts with a **fresh** Redis volume; there is no automatic import,
flush or deletion of the shared historical WSL Redis store (dev DB 1/prod DB 0).
That store was never contacted by these tests. Any live queue transfer or fresh-
queue cutover requires its own reviewed BBC-22 decision before production changes.
Do not remove named volumes to rebuild images. Backup/restore, simultaneous dev/
prod isolation and production rollback are BBC-22 acceptance, not implemented here.

## Readiness, recovery and stopping

Dashboard health performs only `SELECT 1`, returning 200 when the external database
is available and 503 otherwise; it reads no application rows. Bot creation waits
for dashboard readiness (bounded retry), then its actual Redis connection must be
ready before Discord login. Compose also gates bot startup on dashboard/Redis
health. Startup guild/role/settings initialization has a deadline and restarts
through a nonzero exit if it never completes. Command registration now follows
`GUILD_ID` instead of a hardcoded production guild.

The bot health marker requires Discord readiness, completed initialization and
Redis readiness; the probe also checks dashboard health. Redis reconnects with
bounded backoff after replacement. Requests during Redis downtime fail instead
of queuing stale writes. Bot HTTP requests have a timeout and are **not replayed
automatically**, because an uncertain mutation might already have committed.
Later requests reconnect normally. A healthcheck alone does not restart a running
process; `unless-stopped` restarts an exited process. Dependency recovery and failed
operations remain observable through health/logs.

On SIGTERM/SIGINT, bot stops app timers/collectors, removes incoming listeners,
rejects new API work, drains tracked active timer/HTTP work, closes gateway/Lavalink
and Redis, and exits. No queue keys or topics are cleared during shutdown. Redis
QUIT has a bounded fallback for an unavailable peer. The application deadline is
25 seconds inside Compose's 30-second stop grace; remaining third-party timers/
pools are released on process exit. Ephemeral game collectors do not launch games
or payout work while shutting down. Forced interruption cannot guarantee completion
of every Discord action; it never triggers automatic mutation replay.

Dashboard stops accepting new HTTP connections, waits for active requests and closes
Next within 25 seconds. Its signal listeners stay installed while draining because
Prisma 4 otherwise exits with signal status 143 when one-shot listeners disappear.
Compose stops dependent bot before dashboard/Redis during
normal project shutdown. Logs go to bounded Docker logs (10 MB × 3); the container
bot disables local rotating-file logging. Local checkout logging stays unchanged.

## Verification record and remaining acceptance

Verified on Windows Docker Desktop with a separate `bbc21-smoke` project and port
3002. The temporary inputs were restricted to the BBC-15 reviewed development Neon
endpoint, with session `transaction_read_only=on` independently checked. OAuth and
bot tokens were synthetic; no Discord login, command registration, portal change,
Lavalink connection or application/database mutation was used. Redis/topic writes
were synthetic and confined to the newly created test volumes.

Evidence completed:

- Credential-free builds of both images, including a `--no-cache` bot build;
  Prisma 4.16.2 generation and Next 12.2.5 production compilation passed.
- Linux canvas, @napi-rs/canvas, both applicable sharp modules, generated Prisma,
  Lua commands, JSON/image/font assets and non-root execution passed.
- Filtered context: 254 files, zero env/key/backup/dump files and zero matches
  against nine existing development secret values. Runtime application-file,
  image configuration and layer-command inspection found no embedded secrets or
  schema-mutating steps. Public/dummy build values are deliberately not secrets.
- Effective Compose mapping and actual Windows listener were only 127.0.0.1:3002;
  host IPv6 and two non-loopback addresses rejected connections. The default
  production mapping is statically 127.0.0.1:3000; that occupied live port was not used.
- Production-build dashboard readiness in the isolated stack, internal service-name routing, actual bot
  HTTP query/POST transport using two **read-only** missing-setting lookups,
  Redis PING/Lua, and literal dollar/quote runtime env preservation passed.
- Real HTTP foreign-Origin/Host/cross-site attempts returned 403, unsupported
  tRPC mutation content type returned 415, and normal auth-provider metadata passed.
- Recreated all three test containers with unchanged volumes; modified topic and
  Redis sentinel survived. Independently replaced Redis while the actual bot Redis
  client remained alive; it reconnected and read the retained sentinel.
- Focused guard/OAuth, topic seed/exhaustion, readiness/retry and shutdown fixtures;
  affected BBC-18/BBC-20 regressions: **56 passed, 0 failed**, including 10 BBC-21
  tests. Both workspace TypeScript checks and `git diff --check` passed.
- Missing runtime configuration failed explicitly in both images with networking
  disabled. The real bot entrypoint failed cleanly on unreachable test Redis and
  exited 0 in about 2.5 seconds on SIGTERM after a synthetic Redis handshake stalled
  before gateway login. The synthetic bot and Redis stopped with exit 0. Final
  Prisma-backed dashboard readiness passed, then dashboard/Redis shutdown exited 0
  in approximately 0.94 seconds. An earlier 143 result exposed the Prisma signal
  interaction and was superseded by this successful verification.

Final image identifiers:

| Local image | Verified identifier |
| --- | --- |
| `botlog-bbc21-bot:verify` | `sha256:a3c11a0ce4f31f81bdd63db940e53eab8036ef85a4e178cf05e6d4115ccaecca` |
| `botlog-bbc21-dashboard:verify` | `sha256:f28e9efef150064ebd8da9025fa2601def13b6c4d036595c9fce8923509e34df` |

All test containers are stopped. Test images, stopped containers and synthetic
named volumes are retained for inspection; no volumes were deleted. Temporary
private smoke inputs remain in the user temp directory, located by
`bbc21-compose-path.txt`; they contain the development read-only connection, not
production credentials. No real OAuth secrets or bot token were copied into them.

### Historical incomplete status — superseded by the owner revision above

**BBC-21 was not yet marked Done at this earlier checkpoint.** The real Discord gateway/ready path, active
music/collector shutdown and reconnection to an independently isolated external
Lavalink have not been exercised together. The source checkout contains known
development identities, but a safe external music/gateway exercise was not established
in this run. Those checks remain BBC-21 acceptance; synthetic probes are not a claim
of full bot operation. Remote-machine LAN probing was not performed. Production
rollout, data restore and full environment/recovery acceptance remain BBC-22.

No production services/data/credentials were modified, no migrations ran, and no
commit, push or deployment was performed. The next deployment-path issue is
**BBC-22**, blocked until BBC-21's remaining acceptance is met; BBC-19 remains an
independent performance backlog. No other issue was started.
