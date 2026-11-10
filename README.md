# Botlog

Botlog runs a Sapphire/discord.js bot and a Next.js dashboard with its API. Docker Compose runs the bot, dashboard/API, and Redis on Windows Docker Desktop in Linux container mode. PostgreSQL is hosted by external Neon; Lavalink is also external. Music playback is currently broken and tracked separately in BBC-27.

## Local access and architecture

| Component | Address |
| --- | --- |
| Dashboard and Discord OAuth, development | http://127.0.0.1:3001 |
| Dashboard and Discord OAuth, prepared production Docker | http://127.0.0.1:3000 |
| Bot to dashboard/API inside Compose | http://dashboard:3000 |
| Bot to Redis inside Compose | redis:6379 |

Only the dashboard publishes a host port, bound to 127.0.0.1. The bot, Redis, Neon, and Lavalink have no inbound host publication in Compose. The dashboard's /api/trpc routes use the shared API and Prisma client; there is no separate API or PostgreSQL container. Browser requests use relative URLs. The development Discord redirect registered for BBC-20 is exactly `http://127.0.0.1:3001/api/auth/callback/discord`; a production redirect for port 3000 is still a BBC-28 prerequisite.

## Configuration

Use Node 22 for local npm work, matching both Debian Bookworm Dockerfiles and the workspace engine metadata. Docker builds use the lockfile. For local development, `.env.example` lists placeholders; the root `npm run dev` copies the root `.env` into the dashboard workspace. Keep that file development-only. For Docker, use the sanitized templates `docker/compose.env.example`, `docker/bot.env.example`, and `docker/dashboard.env.example`. Place filled runtime files outside this repository with restricted access. Compose supplies the internal API URL, Redis address, and topic-data path. Put the intended environment's external Neon URL only in the dashboard runtime file and external Lavalink settings only in the bot runtime file. Do not put a shadow database URL in runtime files.

The Docker build uses synthetic validation values and needs no live credentials or database connection. Building or starting images does not run Prisma push or migrations. Any future schema change needs separate review and approval. The public invite URL is a build input, so a changed URL needs a reviewed dashboard rebuild. Discord application, guild, database, auth secret, and writable volumes must remain separate between development and production.

## Windows workflow

1. Read [Docker implementation and verification](docs/bbc21-docker.md) for the images, native assets, network boundaries, and focused test evidence.
2. Read [deployment and recovery](docs/bbc22-deployment-and-recovery.md) before preparing a reviewed release. It gives the guarded `node scripts/deployment.cjs check/status/up/stop/logs` commands, immutable image manifest, port rules, approvals, and Redis/topic backup steps. `check` is read-only; `up` can log in the bot and register Discord commands.
3. Use the separate development identity and port 3001 for development. The current manual production bot and dashboard continue to run outside Docker. Production Docker cutover, production OAuth redirect, two-version rollback, and SQL restore rehearsal are pending BBC-28 and separate approval.
4. For a failure, inspect guarded status/logs and service health, preserve the current release manifest and volumes, and follow the runbook's compatible-image rollback or volume recovery procedure. A container image rollback does not reverse database changes. Neon recovery has a separate approval and integrity boundary.

The old `Procfile` and `ecosystem.config.js` are retired placeholders. The existing manual production PM2 process is described only as a recovery fact in the BBC-22 runbook; neither placeholder is an instruction to launch or restart it.

## Dependency plan

### Compatibility and security assessment (BBC-24, 17 October 2026)

The Dockerfiles select the Node 22 Bookworm build and slim runtime images. Node 22 is [an LTS release](https://nodejs.org/en/about/previous-releases), and the BBC-21 Linux builds, native loads, and actual gateway/API startup passed with Node 22.23.3. The bot already declared `22.x`; root and dashboard now do too. Local Node 24 is outside that engine range, so use Node 22 for local install/build verification. Floating `node:22-bookworm` tags should be refreshed to a reviewed current 22 patch when the next release images are built; current tested image IDs are preserved for BBC-28 rollback planning.

| Component | Current verified version and finding | Decision |
| --- | --- | --- |
| Next.js | Dashboard pins 12.2.5 and uses the Pages Router. [Next's support policy](https://nextjs.org/support-policy) lists 12.x as unsupported. The [2025 React Server Components RCE advisory](https://nextjs.org/blog/CVE-2025-66478) excludes Pages Router. A [2026 AVIF image optimization advisory](https://github.com/vercel/next.js/security/advisories/GHSA-2xp9-vwfh-vxw4) includes 12.x, but this dashboard has no `next/image` use or AVIF configuration and Docker exposes only loopback. Do not enable AVIF image optimization or broader network access on this version. | Plan a separate staged Pages Router upgrade to a supported patched line before any exposure expansion. No broad upgrade in BBC-24. |
| NextAuth | Installed 4.24.11 with the Prisma adapter and one Discord OAuth provider. The [email sign-in](https://github.com/nextauthjs/next-auth/security/advisories/GHSA-5jpx-9hw9-2fx4) and [email normalizer](https://github.com/nextauthjs/next-auth/security/advisories/GHSA-7rqj-j65f-68wh) advisories cover this version but require Email provider, which is absent. The [provider-mix-up advisory](https://github.com/nextauthjs/next-auth/security/advisories/GHSA-x445-f3h2-j279) requires multiple OAuth providers and account linking; this app has only Discord. The [malformed Bearer header advisory](https://github.com/nextauthjs/next-auth/security/advisories/GHSA-xmf8-cvqr-rfgj) concerns `getToken()`, which the app does not call. The older [middleware advisory](https://github.com/nextauthjs/next-auth/security/advisories/GHSA-v64w-49xw-qq89) was fixed before 4.24.11, and this app has no NextAuth middleware. [v4 security patch releases](https://github.com/nextauthjs/next-auth/releases) remain available. | Keep v4 behavior for now. Reassess advisories when providers or middleware change; a future v4 patch needs real login, existing-account linking, repeat login and logout checks. |
| Prisma | Installed CLI and client both 4.16.2. It generated and loaded on Node 22/Bookworm in BBC-21, with external Neon PostgreSQL. The [current Prisma support policy](https://www.prisma.io/docs/orm/release-status) discusses 6 and 7, leaving 4 outside maintained lines. Current [Linux requirements](https://docs.prisma.io/docs/orm/reference/system-requirements) include OpenSSL/glibc; the verified image supplies them. | Defer major upgrade. Review generated client, query and transaction compatibility on an isolated development database before choosing a maintained line; never combine with schema migration or production cutover. |
| Native modules | Locked `canvas` 2.11.2, `@napi-rs/canvas` 0.1.71 and Sharp in both workspaces. BBC-21's Debian/glibc build verified compilation/loading, fonts, Lua/assets, image handling and bot startup. | Keep the tested Linux build dependencies. Rebuild and exercise image generation, fonts, Prisma engine and bot readiness after any Node or native package change. |

Minimal upgrade order: (1) keep the current verified Node 22 images and align metadata now; (2) on a separate reviewed change, update within compatible NextAuth v4 and investigate the ESLint/Ajv loader; (3) stage a supported Next Pages Router upgrade with the current tRPC/React/Auth integration; (4) evaluate a maintained Prisma major separately, followed by native dependency and eventual Node-line updates. At each changed stage, run focused build/type checks, authentication and account-linking checks, economy command/transaction fixtures, and Linux-native Docker startup/assets checks. A critical advisory in an actually used path or a failing build moves that affected stage forward. No schema, API, economy rule, or business behavior change is authorized by age alone.

The existing ESLint/Ajv loader incompatibility prevents `next lint` from initializing. BBC-21's production build therefore used `--no-lint` and still typechecked; BBC-20 through BBC-23 focused tests and checks were reused here. The tooling issue remains open and was not repaired in BBC-24.
