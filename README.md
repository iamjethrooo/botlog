# Botlog

Botlog is a Discord bot with a web dashboard for server administration.

## Technologies

| Component | Stack |
| --- | --- |
| Discord bot | Node.js 22, TypeScript, discord.js, Sapphire Framework |
| Web dashboard | Next.js (Pages Router), React, Tailwind CSS, NextAuth.js with Discord OAuth |
| API and data | tRPC, Prisma, Neon PostgreSQL, Redis |
| Audio integration | Lavalink |
| Production release | Docker Compose on Windows Docker Desktop |

## Development quickstart

Use Node.js 22.12 or newer within the 22.x line and a separate development Discord application, server, database,
Redis instance, and Lavalink endpoint. Keep production credentials out of local
development configuration.

1. Install dependencies with `npm ci`.
2. If `.env` does not already exist, copy `.env.example` to `.env`. Fill in the
   development settings, including matching `GUILD_ID` and `BOT_API_SECRET`.
3. Generate the database client with `npx prisma generate`.
4. Apply migrations only to a reviewed, empty development database. For a
   populated database, follow the migration and cutover instructions below.
5. Register `http://127.0.0.1:3001/api/auth/callback/discord` as the development
   OAuth callback. Run `npm run dev` when the development services are ready.

Run `npm run check` for type checks, lint, and synthetic regression tests.
The dependency security tests cover multipart header injection, forged shell
operators, Windows batch arguments, CSS parser depth and escaping, HTML/lyrics
responses, Sucrase compilation and file matching, and the fixed-selector
assumption in the HTML integrations. Zod 4 rejects oversized
arrays early; the API's `boundedArray` helper also stops at the first malformed
entry, including sparse entries, before allocating an error per item. The
100,000-entry bulk ceiling matches the existing leaderboard limit; Discord
command permissions have a 100-entry ceiling.

The reviewed runtime dependency set uses patched HTTP, WebSocket, validation,
and image libraries. The unused legacy `canvas` and `query-string` packages
were removed, and development command runners are development dependencies.
The small `genius-discord-lyrics` patch supports Cheerio's CommonJS exports and
suppresses raw HTTP error logging, which can contain provider credentials.
Run `npm audit` when changing dependencies so development tools are checked too.
The December 10, 2026 dependency review clears the six HTML parser warning
groups by pinning `css-what` 8.1.0. This requires Node 22.12+ so the existing
CommonJS consumers can load its ES module. Keep selectors fixed: upgrading the
parser does not make every selector engine safe for arbitrary user input.

The scoped Sucrase override uses `glob` 14.0.9 while preserving its named,
Promise-based API. `brace-expansion` 1.x uses its compatible 1.1.22 backport.
Unused bot lint packages were removed. Root ESLint 9.39.5 satisfies older
plugins' peer ranges without retaining ESLint 8's vulnerable cleanup packages;
the dashboard still runs ESLint 10. ESLint 9 is deprecated upstream, so remove
that peer pin when those plugins support ESLint 10. The clean Node 22 checks
cover both parser interoperability and the dashboard's existing lint command.

`npm run test:database` starts and removes its own temporary PostgreSQL cluster;
set `BOTLOG_POSTGRES_BIN` to the installed PostgreSQL binary directory if needed.
`npm run test:populated` builds the previous schema, fills it with synthetic
members and activity, then applies the community-tools migration. It compares
every existing table's original column values, tests the new API against that
data, and restores the pre-upgrade backup into a second disposable database.
Both database fixtures use loopback-only clusters and never load `.env` or accept
an application database URL. The populated fixture explicitly uses UTC, as
required for Prisma's timestamp columns.
`npm run test:browser` exercises real React/DOM flows using synthetic API
responses in an isolated Chromium profile. Set `BOTLOG_BROWSER_BIN` if Edge,
Chrome, or `google-chrome` is not found. Neither test logs in or uses application
database URLs. CI runs these checks and the bot/dashboard builds on Node.js 22.

Live Discord verification is opt-in: `node scripts/discord-development-smoke.cjs
start` requires the allowlisted development app/server and the development
rehearsal dashboard on port 3001, with authentication source matching this
checkout. It starts current source on port 3005 with a disposable local database.
Complete OAuth in the browser on port 3001, then run the `login` phase to verify
the account and import only that genuine session into the disposable fixture.
The `purchase` phase tests a role with zero permissions on the development bot
itself and a lost Discord response. Use the authenticated Retry button on port
3005, then run `recover`, `jail`, and `bail-race`. These check delivery, release,
and overlapping jail sentences without charging twice. Sign out on port 3001
and run `logout`; repeat login/logout to check identity preservation. Run `stop`
after the role phases confirm their disposable roles were removed. Existing
services are not restarted. Only normal OAuth account/session writes affect the
existing development database; no migration is applied there. Private session
state and evidence stay under ignored `docs/private/`; temporary database data
is removed at shutdown. Never add this live test to CI or run it against another
Discord app/server.
The `expiry` phase exercises automatic expiry and expired bail with a disposable
role; it does not require a browser login or send messages. The optional
`notifications --approved-dev-messages` phase requires explicit permission to
send a labelled development-channel reminder, an owner test DM, and labelled
simulated-outage/recovery alerts. Leave these messages visible for review; the
temporary database and server are still removed by `stop`.

`node scripts/release-checks.cjs sha256:BOT_IMAGE sha256:DASHBOARD_IMAGE` runs the
packaged rehearsal using immutable, already-built local images. It requires the
allowlisted development rehearsal database and the local PostgreSQL 15 and
migration-tool images named in the script. It runs the complete checks on Node
22, streams a read-only development snapshot without login accounts/sessions
into new isolated PostgreSQL storage, rehearses the pending migration and a
pre-upgrade restore, then sanitizes the copy before running application checks.
The packaged dashboard, compiled bot workers, PostgreSQL and Redis run on a new
internal Docker network. Discord is simulated for this check. It verifies
delegated access revocation, reminders, uncertain-send reconciliation, expiry
races, outage/recovery alerts, and persisted state across service restarts.
The application database role can read and write its tables but cannot create
tables; the rehearsal checks this before starting the packaged application.
Only resources bearing that run's unique label are removed. No existing service
is restarted, no image is pushed, and no production configuration is read.
Sanitized results and immutable image IDs are saved under ignored `docs/private/`.
An optional fourth argument can name a previous result file in that directory
to reuse its passed Node 22 checks. Reuse is allowed only when the source hashes
and production dependency versions in both application images match the
verified immutable test image. The same match is required for a fresh test run.
This development snapshot rehearsal does not replace the final approved backup
and rollout checks on the actual production host.

`node scripts/development-gateway-check.cjs sha256:BOT_IMAGE sha256:DASHBOARD_IMAGE`
boots the actual packaged bot against the allowlisted development Discord
gateway with a new database, Redis instance, network and bot-file volume. Its
test preload blocks every Discord REST write, including command registration,
role changes and messages. It verifies gateway/core readiness and API/Redis
connectivity, then removes only its labelled resources and temporary credentials.
It never uses the configured application database URL. Audio is pointed at an
unavailable loopback endpoint, so this does not verify Lavalink or playback.

Bot builds clear `dist` before compiling so removed commands and helpers cannot
leave stale loader modules behind. Startup uses Discord's `clientReady` event,
and the error-listener helper lives in `packages/bot/src/lib/errorListeners.ts`
instead of the automatically loaded listener directory. The development gateway
check also rejects empty-module and deprecated-ready startup warnings.

## Production setup

Production runs the bot, dashboard, and Redis in the `botlog-production` Docker Compose project. In Docker database mode, PostgreSQL is part of the same project. Before updating it, verify backups and keep the currently deployed manifest for rollback. Preserve the reviewed database mode and existing volume when updating application images.

Docker records the checkout used to launch Compose in its project labels. A
label pointing at `botlog-dev` identifies the location of the Compose files.
The release overlay runs pinned images with production runtime files and named
volumes. It does not mount source code from that checkout.

1. Install Node.js 22.12+ within the 22.x line and use Docker Desktop in Linux container mode with Docker Engine 28+ and Compose 2.30+.
2. Fill in private copies of the [bot environment template](docker/bot.env.example) and [dashboard environment template](docker/dashboard.env.example) outside the checkout. Use the reviewed production Discord application, server, channel IDs, and Lavalink settings for the bot. Configure the dashboard with the database URL matching the reviewed release's Neon or Docker mode, Discord OAuth credentials, and `NEXTAUTH_SECRET`. Use the same bot token in the bot file and in both dashboard token fields. Apply the release's required database migrations through the approved migration workflow before startup.
3. Confirm that the production Discord application has `http://127.0.0.1:3000/api/auth/callback/discord` registered as an OAuth2 redirect.
4. Copy the [release manifest template](docker/releases.example.json) to a private location. Fill in both environment entries with absolute paths to their separate runtime files and reviewed local SHA-256 image IDs for the bot, dashboard, and Redis. Retain the previous release manifest and images for rollback.

For an existing Docker database release, retain its reviewed `database` block,
including the PostgreSQL image, major version, private credential-file path,
and existing volume name. An application update does not authorize changing
the database backend or creating a replacement production volume. Local
release records can supply path references without opening the runtime files;
confirm those references against the intended host during the approved preflight.

Before applying migrations, check the target migration history and count
orphaned giveaway entries, negative inventory quantities, and negative item
prices. Resolve any violations before migrating. Rehearse the backup and
restore on disposable PostgreSQL with `node scripts/postgres-recovery-rehearsal.cjs`.

The schema maintenance migration `20261114000000_schema_audit_fixes` adds
typed giveaway dates and fees, typed cooldown dates, reminder timestamps, and
stable keys for special shop items. It also adds the indexes for robbery and
holdup cooldown lookups. Rehearse the migration with representative table sizes
before scheduling it. The backfills and index builds run in one transaction
and can block writers while it runs.

- This is an additive prerequisite. The current release reads and writes typed
  fields only, while accepting compatible API payloads. Before running this
  release on an existing database, follow [Retiring legacy date fields](#retiring-legacy-date-fields)
  for the coordinated cutover and final removal migration. Older application
  versions cannot run after those columns are removed.
- For older giveaways, the bot verifies the original message in the configured
  channel before saving its location. Review active rows whose location cannot
  be verified, or whose typed deadline or fee could not be backfilled. Recover
  the original guild and channel from the Discord message before filling both
  IDs. The additive backfill retains ambiguous reminder text; review and resolve
  those timestamps before approving the retirement migration.
- The backfill assigns a special item key to the lowest item ID when multiple
  names match case insensitively. Review catalog collisions and check that the
  chosen row owns the intended inventory before rollout. Change display names
  independently of these keys after migration.
- Temporary channel records are unique per guild and owner, and are deleted
  when the guild record is deleted. Deleting a user removes their auth accounts,
  sessions, and inventory. Guild ownership and reminders restrict user deletion.
  Giveaway entries restrict deletion of their giveaway and can include multiple
  tickets for one Discord user. Activity, robbery, holdup, and economy operation
  records retain their Discord IDs independently of live user and guild rows.
- PostgreSQL checks require nonnegative inventory quantities, item prices, and
  typed giveaway fees. The migration SQL defines these checks. Signed balances
  and negative stock for unlimited items are intentional.

Keep real backups and manifests in protected storage outside the checkout.

### Self-hosted PostgreSQL on a VPS

The optional PostgreSQL overlay supports Ubuntu Docker Engine and Windows
Docker Desktop in Linux container mode. Existing release manifests continue to
use Neon. Docker database releases use separate environment-scoped volumes and
roles, with no published database port and no automatic migrations.

Follow [Database operations](docs/database-operations.md) to build the pinned
PostgreSQL image, migrate existing data, configure encrypted half-hourly Google
Drive backups and alerts, schedule weekly restore checks, and recover a database
or VPS. The guide includes the required production cutover gates; adding the
overlay does not migrate data or enable backups by itself.

Routine backup configurations contain one environment's reviewed release and use
Healthchecks as the default alert path. Database rollout requires verified remote
recovery, working alerts and three successful scheduled cycles; a 24-hour soak,
exhaustive Discord command testing and music testing are optional for this scope.
Validate reboot and scheduling on the actual production host; Windows development
reboot checks do not block an Ubuntu VPS deployment.

## API access

Internal bot routes require `Authorization: Bearer <BOT_API_SECRET>`. This includes
user and reminder records, inventories, shop data, settings, economy actions,
giveaway data, robbery logs, and temporary-channel registration. The bot client
adds this header automatically. Anonymous requests and dashboard sessions cannot
call these routes, even when the signed-in user is a server Administrator.

Dashboard server actions check that the signed-in Discord account owns the
requested server or has Administrator permission there. Server settings, volume,
notification settings, channel and role listings, and disabled-command reads also
accept authenticated internal bot calls. A login for another server does not grant
access. User lookups for bot commands return gameplay fields without email or
login profile details; dashboard server lookups return only the signed-in user's
basic profile. Reminder lookups do not include the owner's full user record.

Set the same `BOT_API_SECRET` of at least 32 characters in both runtime files
before updating the API and bot together. Existing internal scripts that called
these routes anonymously must supply the header. Keep the secret out of browser
code and public environment variables. These access changes require no database
migration. Run the offline access regression checks with
`node --test scripts/api-access.test.cjs`; they use synthetic data and do not
contact Discord or the configured database.

## Economy

Botlog uses one shared economy and shop. Set `GUILD_ID` to the same Discord
server in both runtime files. Only that server's owner or Administrators may
manage shared shop items, daily rewards, member coin history, or giveaways in
the dashboard. Wallets and existing balances are not split or moved.

Set the same randomly generated `BOT_API_SECRET` of at least 32 characters in
the bot and dashboard runtime files before updating either service. Local
development shares the setting through the root `.env`. Keep the secret
separate from the Discord token and the dashboard login secret. The bot sends
it to the internal API, which requires it for economy writes. Discord commands
still check player and staff permissions. Update the bot and dashboard together.

Game settlement uses the balance at the time of the result. A game saves all
of its debits, payouts, and applicable cooldowns together, and the same Discord
event returns its saved result. When coins do not split evenly, the first players
in lobby order receive one extra coin each until the remainder is used.

Bail saves the wallet debit, bank credit, and release together. If Discord
cannot remove the inmate role, retry the command to finish the same release.
Snipe checks that the requested message exists before charging and refunds a
charge when Discord explicitly rejects the reply. For a timeout with an unknown
delivery outcome, check the original channel and balance before making a correction.
Starboard rewards save the 200-coin credit and message marker together.

### Weekly economy report

Sign in to the dashboard as the Discord server owner or an Administrator,
choose the server, and open **Economy**. Select a week in the chart to see
eight weeks of activity by source, including the current week. Weeks start on
Monday at midnight in Asia/Manila.

If a refresh fails temporarily, the page keeps the last successful report and
shows its timestamp. If the Discord session expires, sign in again from the
report page.

- **Coins created and removed** measure changes to the coin supply from
  actions that happened in the selected server, such as rewards, fees, and
  staff adjustments. Wallet balances are shared across servers.
- **Into and out of the bank** are movements through the main server bank.
  A 30-coin shop purchase shows as 30 into the bank without changing the
  coin supply. A heist paying out those coins shows as 30 out of the bank.
  A staff deposit funded by new coins counts in both totals.

Apply the `20261114120000_economy_flows` migration through the normal migration
workflow before deploying the bot and dashboard together. The report starts
recording after rollout and marks weeks before the first recorded activity.
Older balances and logs cannot reconstruct historical weekly totals. Direct
database edits and legacy requests without server context do not produce
server activity. If you roll back, weeks that overlap the rollback can contain
gaps in reporting.

Run the offline economy checks with `node --test scripts/bbc17-economy.test.cjs`.
The fixtures exercise the real API procedures with simulated database failures.
The disposable PostgreSQL rehearsal also checks report permissions, weekly
totals, and the Manila week boundary.

### Rewards, shop, history, and giveaways

Apply `20261201000000_audit_features` before starting this version. It adds
wallet history, durable dashboard giveaway requests, and activity types. It
does not change existing balances. The wallet trigger records later cash
changes in the same transaction as the balance change, including direct SQL
updates. History starts at migration time; it cannot reconstruct old activity.
Legacy writes without a named action appear as **Wallet update**. Deleting a
wallet records its closing balance without removing its history.

| Feature | How to use it |
| --- | --- |
| Daily reward | In **Economy**, set Daily reward to a positive whole number. `0` disables it and is the default. Members use `/daily` or the `daily` text command once per calendar day, resetting at midnight in Manila. |
| Shop editing | Open **Shop** to search, create, and edit items, including price, stock, percentage pricing, flags, and reward role ID. Negative stock means unlimited. Existing special items keep their stable behavior when renamed. `/edit-item` edits basic fields by item ID; `/item-info` shows details. |
| Coin history | In **Economy**, enter a member's Discord ID and page through balance changes, amounts, resulting balances, and the saved actor or Discord event where available. |
| Giveaways | Open **Giveaways** to queue a giveaway, inspect participants and ticket counts, end an active giveaway, or reroll a completed one. Times entered in the form use your device's local time. The bot polls requests about every 30 seconds. |
| Activity log | The overview records before/after changes for welcome settings, reward settings, shop edits, and giveaway actions, alongside existing command and voice changes. Filter by type or actor and page through older entries. |
| Runtime status | The overview checks the database, bot, Discord connection, Redis, and audio connection. An audio connection does not prove a track can play. The bot endpoint requires the internal secret and is not published by Compose. |

Transfers and staff wallet changes save a Discord event ID so a repeated API
request cannot apply the same change twice. Role-wide staff changes wait for
each result and report partial failures. Role-wide `take` skips members who
have no wallet, preserving its previous behavior. A new Discord command has a
new event ID: check history before repeating an uncertain result.

Giveaway creation saves a non-payable placeholder before enabling paid entries.
Requests retain their delivery phase and rerolls retain their selected winners.
After a lost Discord response, the bot searches the latest 100 messages for the
original marker. It does not automatically resend an unconfirmed announcement.
Inspect the channel and the request's saved status before creating another
request. An expired setup is marked failed without accepting entries. Run one
bot instance per deployment; these workers are not designed for multiple bots
processing the same queue concurrently.

Shop, inventory, leaderboard, giveaway participants, coin history, and activity
views load bounded pages. Buy autocomplete returns up to 25 matching items.

`bbc shop` shows four items per page with compact inline prices and description
previews. Use the item menu for full descriptions, prices, and stock. Unlimited
items omit stock from both the catalog and details;
sold-out items remain visible. Previous, Next, item selection, and Back edit the
same message. Only the requester can use these controls, and they expire after
two minutes. Item selection refreshes the page so details show current prices
and availability. Numbers follow the same price/ID ordering as `bbc buy`.
Purchases remain separate: use `bbc buy Bodyguard` or `bbc buy 1`, with the
configured prefix substituted for `bbc`. Slash commands remain supported.
The shop page API also returns the total item count for the page-count footer;
the bot falls back to a page number when used with an older API.

Leaderboard requests send server member IDs in a POST body so large servers do
not exceed URL limits. Update the bot and dashboard API together: the paged
leaderboard endpoint requires tRPC `.mutate()` even though it only reads data.
The leaderboard retains its original red server-header embed, configured coin
emoji, and page-count/rank footer. Its paginator loads entries one page at a
time; navigation controls are removed when the paginator closes.
Command failures log the registered command name, recognized error type/code,
and HTTP status when available. Raw errors, request URLs, and member lists are
omitted from these log entries.

Discord REST uses a scoped IPv4 dispatcher and connection reuse to reduce cold
acknowledgement delays. See [Discord acknowledgement transport](docs/discord-interactions.md)
for the real slash-command verification, regression test and remaining limits.

### Commands and restart recovery

`/help` is available to members. Bank adjustments, economy statistics, heist,
holdup, roulette, superstarboard, horoscope, tarot, fortune-cookie, avatar, and
snipe commands accept slash inputs and share their text-command logic. Longer
commands acknowledge privately and post results in the channel. Use the slash
options to create, join, or start a lobby. `/superstarboard` takes a message ID
from the current channel; the text version uses a reply. `/change-avatar`
takes an image attachment. `/say message:` is Administrator-only and posts
with mentions disabled. Weather uses Philippine city names and requires
`WEATHER_API` in the bot environment.

Coinflip, heist, holdup, and roulette each use one compact Discord message with
the relevant bet or target, a relative start/expiry time, and the current players.
Join buttons update that message; Start is host-only. Existing slash and text
join/start actions use the same lobby. Buttons recheck current membership,
channel rules, jail roles, and each game's eligibility. No images or help panels
are included. Start buttons are visible to everyone because the lobby is a
shared Discord message; non-host clicks receive a private explanation.
Successful joins and starts only update the lobby; they send no extra confirmation.
Game slash commands also remove their private processing placeholder when finished.
Countdowns say **Auto-start**, with Discord showing the remaining time below;
a host or full crew can start earlier.
`CHINESE=true` restores Chinese heist lobby labels, buttons, feedback, and results;
other games retain their existing language. A failed heist with zero jail time
reports that the crew was caught without claiming they were jailed.

Coinflip starts when its opponent joins and expires after 60 seconds otherwise.
Heist and holdup retain solo attempts and start when the host requests it, their
configured deadline arrives, or their configured crew limit is reached. Roulette
requires two players and retains its configured bet limits, deadline, and player
limit. Joining does not reserve coins; the existing settlement APIs check current
funds and applicable cooldowns and save each game's result once.
Settlement also checks typed jail deadlines for all four games. Heist and holdup
receipts bind new attempts to the submitted crew and order, so retries cannot
replace participants or change who receives remainder coins. Older receipts
remain replayable for their original crew even when their stored order differs.

Roulette edits the same message for each trigger pull, in joining order, stopping
at the recorded loser. It retains five click and five bang message variations,
with “You got lucky!” replacing “Nice reflexes!” to match the game's reliance on luck.
Each confirmed edit is followed by a one-second pause;
slow Discord responses or rate limits can lengthen that pause. The bang remains
for one second before the same message changes to the payouts. Players after the
loser do not take a turn but still share the winnings. Coins are settled before
the reveal. A failed edit never rerolls or repeats payment. Unconfirmed results
direct members to staff, since normal players do not have staff coin-history tools.

Help and autocomplete include both global commands and commands registered for
the current server. A server registration takes precedence over a global command
with the same name.

Automatic jail release refreshes the configured inmate role every 30 seconds.
Changing the role does not require a restart. New heist settlements also retain
the original inmate role and deadline in durable recovery records. These roles
are reloaded after a restart so older assignments can still be released. Review
members whose sentences predate these recovery records before retiring a role.

Deleted messages intentionally stay in the in-memory snipe cache without a
time limit. They are lost when the process restarts; no expiry was added.

Keep `BOT_DATA_DIR` on persistent storage. Compose mounts `bot_data` there.
`game-lobbies.json` records unfinished heist, holdup, roulette, and coinflip
lobbies. After a restart, the bot announces their cancellation instead of
replaying unfinished settlements. New entries include the Discord message ID so
the bot closes that original message and removes its buttons. Older entries, or
deleted lobby messages, use a channel notice. Saved results remain authoritative
in staff coin history. Failed cancellation notices retain their journal entries.

Run `node --test scripts/game-lobbies.test.cjs scripts/audit-features.test.cjs`
for offline lobby, concurrency, roulette timing, failure, and restart checks.

Scheduled topics keep a `topics.txt.delivery.json` journal next to `topics.txt`.
A topic leaves the queue only after delivery is confirmed, and the next send
time survives a restart. Unknown sends are reconciled against recent Discord
messages. If delivery is still uncertain or someone edited the queue during
delivery, inspect the channel and both files before an operator repairs the
journal; blindly clearing it can duplicate a post or discard a topic. Preserve
both files in backups. Occupied temporary voice rooms remain available when
their owner leaves and are removed after the last guest leaves.

### Member accounts and setup

Apply `20261202000000_remaining_features` before starting this version. Release
the API/dashboard and bot together. It adds schedules and delivery records,
recovery actions, reward policies and streaks, community goals, operator settings,
and pending voice ownership changes. Existing shared wallets and snipe retention
are preserved. This additive migration preserves legacy date columns; the
separate retirement migration below removes them only after a reviewed cutover.

Open **My account and reminders** from the account menu, or visit `/member`.
Wallet, inventory, cooldown, and coin-history queries verify membership of the
configured server and always use the signed-in Discord ID. Members cannot
read another account by supplying its ID. Personal reminders belong to the
signed-in account and do not require Administrator permission.

Admins open **Setup checklist** in the server sidebar. It checks saved settings,
the starboard destination, inmate role hierarchy, and relevant permissions.
The form edits starting cash, chat reward bounds and interval, the inmate role,
and the starboard channel. Starting cash affects future wallet initialization;
it does not reset existing balances. Optional welcome and voice features link
to their configuration pages. Private bot runtime channel IDs and service keys
still need an operator check. Secret values are never displayed here.

### Reminders and announcements

Members create Discord DM reminders under **My account → My reminders**.
Admins schedule channel posts under **Announcements**. Select a date, time,
and IANA time zone such as `Asia/Manila`. Invalid daylight-saving gaps and
ambiguous repeated local times are rejected. Repeats use elapsed intervals
(hour, 24 hours, or seven days), so a local hour can shift at a clock change.

The worker polls every 30 seconds. After downtime it sends one overdue
occurrence and advances repeating schedules to the next future occurrence,
instead of replaying every missed repeat. Each occurrence has a unique saved
delivery record. Unknown sends are checked against the latest 100 destination
messages; unconfirmed sends are not automatically repeated. Review delivery
status before scheduling a replacement. Cancelling stops pending occurrences;
a send already in progress may still arrive. DM failures can require the
member to allow bot DMs. Mentions never ping from scheduled posts.

Schedule lists open on **Active**. Use **History** for stopped or completed
schedules, including delivery status, and **Previous** / **Next** to browse older
pages. Completed history cannot hide an enabled schedule.

An unavailable or forbidden destination is marked failed before sending.
Temporary destination lookup failures wait at least 30 seconds before retrying
and do not block other queued messages. Once a send may have happened, failures
remain uncertain and are checked against recent messages instead of resent.

Readable legacy reminders are copied into the scheduler during migration.
Recognized repeats are `hourly`, `daily`, `weekly`, and no repeat. Unknown
repeat text is preserved with the copied schedule disabled for review.
Unreadable dates remain in the legacy table until an operator resolves them.
New calls to the old reminder API also create scheduler records; deleting
through that API cancels pending scheduler delivery.

### Coin recovery

**Coin recovery** lists delivery records created by this version, with amounts,
members, available Discord links, and saved status. Paid shop-role delivery
and bail-role removal can be retried through idempotent Discord role operations
without another charge. Failed permission updates require an admin retry.

Snipe and starboard sends with unknown outcomes require a channel check.
The dashboard cannot blindly resend or refund them. Explicit Discord send
rejections return the saved fee at most once. Starboard payment, reservation,
and recovery record are saved together before sending. Stale unconfirmed
non-role attempts become **UNCERTAIN** after two minutes.

After checking Discord and coin history, an admin can apply a signed wallet
correction with a reason. The form confirms the member, amount, and current
balance. If that balance changes before submission, the API rejects the change.
Repeating the same request returns its saved result. Corrections and review
notes appear in activity history. Marking an action reviewed does not move
coins. Records from before this migration cannot be reconstructed.

### Voice-room controls

Run `/room` to open owner controls for rename, lock/unlock, member limit
(`0` means unlimited), and ownership transfer. Only the current owner, while
inside the room, may use these controls. Transfer targets must be human members
in the room and cannot already own another temporary room. When the owner
leaves an occupied room, the bot tries to transfer it to an eligible remaining
member. If none is eligible, the room remains until empty.

Ownership changes save the old and new owner before updating Discord grants.
Incomplete permission changes retry every 30 seconds and survive a restart.
The old owner's room-management grants are cleared after the new owner receives
access. Ownership changes grant no server-wide role or permission.

### Reward limits and community goals

In **Economy**, streak bonuses are disabled by default. Admins set a bonus
for each extra consecutive Manila-day claim, a maximum extra days counted,
and a per-claim cap. Base `25`, bonus `5`, and limit `3` gives 25, 30, 35,
then 40 coins on later consecutive claims, subject to the cap. The cap must
cover the base reward. Missing a day restarts the count. Streaks use recorded
claims only; old activity is not backfilled. Changing rules does not pay an
already claimed day again or adjust existing balances.

Admins create, pause, or resume community contribution goals. Members see
progress and choose whether to contribute from their own wallet. One transaction
debits the wallet, credits the main server bank, and advances the goal. The
same request cannot contribute twice or exceed the remaining target or balance.
Progress tracks historical contributions; normal bank/game flows may still
spend the bank. Goals do not mint coins or automatically pay completion bonuses.

Member and administrator goal lists separate **Active** goals from paused or
completed **History**. Both views have **Previous** / **Next** page controls.

### Operator alerts and playback tests

Music requires **Lavalink 4.2.2 or later** and the pinned lavaclient 5 release
candidate in the lockfile. Lavalink 3 is incompatible with Discord's required
voice encryption. Configure `LAVA_HOST`, `LAVA_PORT`, `LAVA_PASS`, and
`LAVA_SECURE` for a separate development server when testing. Existing Redis
queue entries keep their saved track format. Spotify resolution uses a small
adapter for its older plugin; Spotify still requires its own credentials and
a working YouTube source on the audio server. Lavalink 4's built-in YouTube
source is disabled by default; configure the maintained YouTube plugin before
checking search or Spotify playback. Direct audio files do not need it.

For playback independent of YouTube, `/play query:https://your-audio-host.example/song.mp3`
accepts a direct audio-file URL through Lavalink's enabled HTTP source. The URL
must be reachable from the audio server and return a supported audio file,
rather than an HTML player page. Use recordings you own or are permitted to
stream. Plain-text searches still go to YouTube, and Spotify links still resolve
through YouTube; neither automatically switches to HTTP audio.

The checked-in audio templates disable SoundCloud, Bandcamp, Twitch, Vimeo,
NicoNico, and local files. Those require a separate configuration change and
source-specific verification before use. No alternative catalog plugin is
installed by this setup.

For production, `docker/lavalink.compose.yml` runs the pinned audio image as a
separate Compose project on the application's existing private network. Set
`LAVALINK_IMAGE` to the reviewed immutable image ID, `LAVALINK_NETWORK` to
`botlog-production_default`, and `LAVALINK_CONFIG_FILE`, `LAVALINK_ENV_FILE`, and
`LAVALINK_YOUTUBE_PLUGIN_FILE` to protected absolute paths outside the checkout.
The environment file supplies `LAVALINK_SERVER_PASSWORD`; use the same password
in Lavalink's `application.yml` and the bot's `LAVA_PASS`. The bot connects to
`lavalink:2333` with `LAVA_SECURE=false` on that private network. No audio-server
port is published to the host. The health check authenticates a version request;
also verify the YouTube plugin and a search result before enabling music commands.

The bot retries its Lavalink WebSocket connection every five seconds without an
attempt limit, including when Lavalink is unavailable at bot startup or restarts
later. Music commands report the audio server as offline until the connection
is restored; restarting the bot is not required. Reconnecting does not guarantee
that an interrupted track resumes after a full Lavalink restart.

Start private Lavalink configuration from
[`docker/lavalink.application.example.yml`](docker/lavalink.application.example.yml).
The development provider check uses this same configuration, with a disposable
password. Test provider changes against real voice playback before copying the
reviewed configuration into a production runtime file. Container health and
successful song searches do not establish that an audio stream can be played.
The commented OAuth configuration requires a separately approved account sign-in
and a private `YOUTUBE_REFRESH_TOKEN`; it is not an anonymous-playback fix.
The complete OAuth template is
[`docker/lavalink.oauth.application.example.yml`](docker/lavalink.oauth.application.example.yml).
It uses the authenticated `TV` client for playback and `WEB` for search and
metadata. Supply the refresh token in the private Lavalink environment file;
never put it in this checkout's tracked configuration or the bot environment.

If the provider cannot stream a queued track, the bot reports the failure and
skips it. Failed tracks bypass repeat mode. When no tracks remain after a
failure, it disconnects with a playback-failure message. When the queue finishes
normally or playback is paused, the bot stays in voice without an inactivity
timeout. Use `/leave` or the player's Stop button to disconnect. A stuck track
is stopped and skipped. Provider exceptions are logged without raw URLs or
credentials, and a missing music message cannot prevent voice cleanup.

`/queue` shows the current track and pages of ten upcoming tracks, including a
clear response when no upcoming tracks remain. Positions used by `/remove`,
`/move`, and `/skipto` refer to the numbered upcoming tracks, starting at 1;
the current track is separate. `/move` confirms the new position, and `/skip`
reports when there is no current track to skip.

Use `/play query:<YouTube playlist URL>` to add the available tracks in playlist
order. A watch or shortened YouTube link containing `list=` imports the whole
playlist; remove `list=` to request just that video. The reply reports the number
of tracks returned by Lavalink and where they were added. Private, unavailable,
or empty playlists receive an explanation. Playlist size and unavailable-item
handling depend on the provider's returned results; missing tracks are not
reconstructed. An unsuccessful lookup does not make the bot join voice.

YouTube Music share links work in `/play` too: a `music.youtube.com/watch?v=...`
song link adds one track; playlist links and album links containing `list=` add
the available playlist tracks. Share parameters such as `si=` are ignored.
As with regular YouTube links, a song link that includes `list=` imports the
playlist; remove that parameter to add only the song. Direct Music `browse/`
pages are not converted into playlists; use the album or playlist's share link
containing `list=`.

Autoplay is off by default. Run `/autoplay enabled:true` or use **Autoplay: Off**
on the player to enable related YouTube tracks for the current voice session.
When the manual queue runs out, including after skipping the last track, the bot
requests a related-track mix and selects one non-live track not among the last
20 tracks remembered by this running process. Manually queued or already-playing
tracks take priority. Lookup failures, no new candidates, or a ten-second timeout
end playback while keeping the bot in voice. Failed playback does not trigger
more autoplay attempts. `/autoplay enabled:false` stops future recommendations;
it does not interrupt the current track. **Stop & Leave** and `/leave` clear the
setting. The setting is stored alongside the queue in Redis with its existing
two-day inactivity expiry; no database migration is required.

The player has separate **Pause/Resume**, **Skip**, **Stop & Leave**, volume,
**View Queue**, **Shuffle**, and autoplay controls. Queue browsing from the player
is private to the requester. Controls acknowledge clicks before slow operations,
report failures, and reject users outside the bot's voice channel or controls
belonging to a replaced player. Both the queue view and player show autoplay's
current state. The dashboard's command management can enable or disable the new
`/autoplay` command like the other music commands.

Start the audio project through the approved rollout with
`docker --context desktop-linux compose --env-file NUL -p botlog-production-audio -f docker/lavalink.compose.yml up -d --no-build --pull never --wait`.
Keep the previous bot runtime file, command-toggle settings, pinned images, and
audio configuration for recovery. Rollback restores those bot settings and stops
the audio project; it does not restore an older database. Keep the audio runtime
files with the private release records, since the application's database backup
does not preserve this separate service's configuration.

The production audio rollout on 24 December 2026 pins YouTube plugin commit
`aec0f81f607d3a1a74065255d8b2e5557854cbe0`. Its private configuration uses `TV`
for playback, `WEB` for search with playback disabled, and a separate production
account under `plugins.youtube.oauth.tv.refreshToken`. The checked-in OAuth
template above targets stable plugin 1.18.2, whose token setting is instead
`plugins.youtube.oauth.refreshToken`. Use the schema matching the pinned plugin.
Startup, production-account token refresh, and automatic bot reconnection were
verified for this rollout; provider playback remains unverified. The previous
plugin and runtime files are retained with the private audio release records.

YouTube's newer playlist metadata layout needs the focused
[playlist parser patch and verification tools](docker/youtube-playlist/README.md)
for this pinned revision. The patch was deployed on 24 December 2026. Production
loaded 600 tracks from the reported playlist, and the isolated verification
checked metadata and order across six pages. Lavalink is healthy and the bot
reconnected automatically without restarting.
The updated plugin supports complete imports with
`lavalink.server.youtubePlaylistLoadLimit: 0` and rejects repeated continuation
tokens. It was deployed with that setting on 24 December 2026, and production
loaded 783 available tracks from the reported playlist. Isolated metadata
verification reached the playlist's end across nine pages. The bot reconnected
without restarting, and the previous plugin and configuration remain available
for rollback. Apply the zero setting only with the updated plugin; see the
linked build and rollout instructions.

Under **Service monitoring**, choose an operator text channel and enable alerts.
They are disabled by default. The bot checks Discord, Redis, the audio connection,
and database/API every 30 seconds. A sustained 90-second failure produces one
notice, followed by one recovery notice. Direct bot-channel delivery waits for
the bot's Discord connection to recover. Last settings and incident state live in
`BOT_DATA_DIR/health-incidents.json`, preserving a known operator channel during
a later API outage and preventing duplicate confirmed notices after restart.
Unknown sends require review if absent from recent messages; they are not
blindly resent. Back up this journal too.

To send the live server's service alerts to a private channel in the dev Discord
server, create a webhook in that channel. Set `OPERATOR_ALERT_WEBHOOK_URL` to
its private URL and `OPERATOR_ALERT_CHANNEL_ID` to `1578025546175086684` (the
chosen dev alert channel) in the **live bot's private runtime environment**.
Set both values; leaving both blank uses the dashboard's
operator channel. This overrides only the alert destination. Keep `GUILD_ID`,
bot credentials, API, and database settings pointed at the live environment.
Enable service alerts in the live server's dashboard. The live bot does not need
to be a member of the dev server. The webhook's channel is checked against the
configured channel ID before posting. Forwarded
notices include the source server ID to distinguish them from dev incidents.
An invalid override or a webhook for a different channel never
falls back to the live channel. Apply runtime changes through the approved live
release workflow; editing this checkout does not reroute a running deployment.
Webhook delivery uses Discord's confirmed response. If the response is lost,
the incident stays pending for operator review and is never automatically resent,
including after restart. Webhooks cannot search channel history to reconcile an
unknown send. Review Discord and the incident journal before resolving it;
recovery notices for that incident wait until the uncertain send is resolved.
The direct bot-channel route retains its existing nonce reconciliation.

On December 22, 2026, the packaged webhook-routing candidate passed 30 selected
regression checks. Its compiled service monitor then delivered a clearly labelled
simulated outage and recovery through the existing webhook to the dev alert
channel; both messages were read back from Discord. The isolated check preserved
the 90-second threshold, suppressed duplicate notices across module reloads,
used cached settings during a simulated settings outage, and required no Discord
gateway connection. No live service was stopped to generate the test notices.
After both delivery checks passed, the bot-only release was deployed. Service
health passed and all 327 wallets reconciled without discrepancies; the API,
database schema, existing balances and wallet baseline were retained.

Database backup and restore-check alerts have a separate delivery path. Point
the **live** Healthchecks checks at a Discord integration for the same dev
channel; if the optional `discordWebhookFile` is used, its private URL must also
belong to that channel. See [database alert routing](docs/database-operations.md#send-live-database-alerts-to-the-dev-discord-server).

For an optional controlled test, an Administrator joins a test voice channel
and runs `/music-test url:` with an HTTPS audio file at most ten seconds long.
Everyone in that channel may hear it at low volume. The test refuses an occupied
player or queue, temporarily blocks `/play`, and disconnects its own player
afterward. Audio-server start/end events cannot prove a person heard sound;
someone in the voice channel must confirm that.

For an automated development-only check with locally built images, run:

```powershell
node scripts/development-gateway-check.cjs <bot-image-sha256> <dashboard-image-sha256> --audio-registration
```

The script accepts only the Betalog development application and Botlog Support
Server. It creates disposable PostgreSQL, Redis, and Lavalink services, resolves a
locally generated quiet melody through the bot's HTTP URL handler, plays it in
the empty General voice channel, and verifies
the voice connection, transmitted frames, playback completion, and controls.
It registers the current guild commands, reads their definitions back, and
restores the original command IDs, settings, and permission overrides after
stopping the test bot. Global command writes and unrelated Discord REST writes
are blocked. Temporary services and credentials are removed. Registry backups
and sanitized evidence remain under ignored `docs/private/` for recovery and
review. This check cannot verify what a listener hears, YouTube search, or
Spotify account access.
Lavalink's packet counters need a full minute of continuous playback, so the
automated check repeats its six-second file for up to three minutes and stops
if someone joins the test channel. `--audio-only` runs that audio check while
blocking all command-registration writes.
When running this check from an isolated source copy, set
`BOTLOG_DEVELOPMENT_ENV_FILE` to the original private development `.env` path.
The same development app/server allowlist still applies; the file is read,
not copied into the source copy or retained evidence.

To check real YouTube search and Spotify resolution/playback, download the
[official youtube-plugin 1.18.2 release](https://github.com/lavalink-devs/youtube-source/releases/tag/1.18.2)
outside the checkout and set `BOTLOG_YOUTUBE_PLUGIN_FILE` to its absolute JAR
path. The runner verifies the release's SHA-256 before loading it. Development
`SPOTIFY_CLIENT_ID` and `SPOTIFY_CLIENT_SECRET` must be present in the selected
development environment file. Run:

```powershell
node scripts/development-gateway-check.cjs <bot-image-sha256> <dashboard-image-sha256> --audio-only --music-providers
```

To test an approved OAuth configuration, set `BOTLOG_YOUTUBE_OAUTH_ENV_FILE` to
an absolute path to a private environment file containing only
`YOUTUBE_REFRESH_TOKEN`. The runner selects the OAuth template and passes this
file only to its disposable Lavalink container. It never includes the token in
its evidence report. The file remains available for subsequent checks; keep it
outside version control and revoke account access when it is no longer needed.

For a development-only snapshot compatibility review, use `--audio-only
--youtube-compatibility` instead of `--music-providers`. Set
`BOTLOG_YOUTUBE_COMPATIBILITY_MANIFEST` to a private JSON file containing the
absolute plugin `file` path, its verified `sha256`, and the full commit hash as
`version`. Keep `BOTLOG_YOUTUBE_OAUTH_ENV_FILE` set. This separate mode tests
plugin startup, HTTP voice playback, OAuth loading/refresh, and YouTube metadata;
it does not play YouTube or Spotify audio. It adapts the snapshot's OAuth 2.0
schema (`oauth.tv.refreshToken`) in the temporary development config and expects
the `/youtube` endpoint's token-list response. This check leaves the 1.18.2
templates and production configuration unchanged. Passing it does not establish working
YouTube playback or approve a production upgrade.

The snapshot metadata check covers both a direct video URL and text search
through the bot's result adapter. Its former `dQw4w9WgXc` fixture returned an
empty result with both plugin 1.18.2 and the snapshot during comparison. That
alone did not establish a snapshot regression. When a metadata fixture returns
`NO_MATCHES`, compare the same query against the baseline before changing client
configuration or attributing the failure to the adapter. Metadata success still
does not establish playable audio.

This mode enables the plugin only on the temporary Lavalink server. It uses the
packaged app's search function, resolves a public Spotify track to YouTube,
and includes the two YouTube URLs reported failing on 22 December 2026. It
plays each source at low volume until fresh audio-frame counters arrive
(at least one minute, at most three minutes per source). The voice channel must remain empty. All Discord REST
writes, including registration, remain blocked. Spotify credentials are passed
only to the temporary bot and removed with its temporary environment file.
The check reads public catalog metadata; it does not change a Spotify account,
playlist, or playback device. Results describe automated delivery, without a
human listening check.

The provider check waits up to three minutes because Lavalink reports frames
for a complete wall-clock minute at the next statistics update. A healthy
YouTube stream can therefore have an advancing position without a usable
frame sample after 90 seconds. The check requires a fresh sample from the
current player; a start event, advancing position, or an earlier player's
counters do not establish delivery. Its evidence includes each fresh statistics
sample and the final voice connection state. Run
`node --test scripts/music-providers.test.cjs` for offline regression checks
covering delayed, missing, and stale counters.

Voice disconnect cleanup stays tied to the player observed with that event.
If a newer player or voice connection appears while Discord/Redis cleanup is
waiting, the old cleanup leaves the replacement player, queue and embed pointer
alone. A current manual disconnect still clears its own queue and player.

### Retiring legacy date fields

The release also retains production's existing `/color-role` command, voucher
consumption checkpoints, expiry worker, and color-role migrations. A claimed
color stays pending until its qualifying voucher role has been removed; a
restart retries that step without charging the member again. Existing claims
and the shop's separate ordering-access roles survive this update.

The current API and bot use typed dates, fees, and jail durations only.
`20261202010000_retire_legacy_dates` removes ten obsolete columns from `User`,
`Giveaway`, and `Reminder`. Existing API input names and response aliases remain
available: they are converted at the API boundary, rather than stored twice.
Reminder date responses use UTC ISO timestamps. Giveaway start milliseconds are
preserved, including when the old start string was rounded to whole seconds.

For an existing database, this is a coordinated maintenance cutover. Stop the
bot and API/dashboard, review **all pending migrations**, close the rollback
window for the older release, and take a backup that has been successfully
restored and checked. Confirm the exact target with the operator before making
changes. The flags below are operator attestations; the scripts cannot prove
that the services are stopped or that a backup is usable.

Run the read-only report first:

```powershell
node scripts/legacy-date-readiness.cjs --database-url-file C:/private/reviewed-target.txt --rollback-window-closed --backup-verified
```

The private file contains only the reviewed PostgreSQL URL. Neither maintenance
script loads `.env` or uses an ambient `DATABASE_URL`. Keep the file outside the
repository and restrict access. The report runs in a read-only transaction and
prints counts, not individual rows. `issues` require manual review; `backfills`
are missing typed values that can be filled without replacing an existing
value. Source checks flag old column names in storage calls, while allowing
compatible API aliases. A `retired` report means the columns are already gone;
`partial` or `missing` requires inspecting the schema before proceeding.

After explicit approval of the target and cutover, run:

```powershell
node scripts/legacy-date-cutover.cjs --database-url-file C:/private/reviewed-target.txt --apply-approved --rollback-window-closed --backup-verified --services-stopped
```

The command applies prerequisite migrations using a temporary migration manifest
and the selected URL, then reruns readiness. If conflicts block retirement,
prerequisite migrations may remain applied; keep the services stopped and review
the report. It never chooses which conflicting value to keep. The final SQL
locks the three source tables (with a ten-second lock timeout), fills valid
gaps, rejects conflicts or malformed values, archives the original values and
typed snapshots, and drops the columns in one transaction. Repaired reminders
also receive missing scheduled-delivery records. Existing schedules are retained.

`LegacyDateArchive` stores only the retired fields and corresponding typed
values, keyed by table and record ID. Update, delete, and truncate triggers
protect this archive from ordinary writes. It has no application API. It is
an inspection record, **not a full backup or a rollback mechanism**.

The command records the original migration in Prisma history after SQL succeeds.
If history recording is interrupted, rerun the same approved command: it checks
the retired schema and completes the record without repeating removal. Inspect
any failed migration history before retrying; resolve a failed entry only after
confirming what actually committed. Do not run a bare `prisma migrate deploy`
as a substitute on a populated database: the removal gate will reject it.
Fresh empty databases can apply the migration normally.

Start the matching bot and API/dashboard release together after the cutover is
confirmed. Startup checks require complete migration history. Rolling back to
an older binary requires restoring the verified pre-cutover database backup,
which also discards subsequent writes; plan that recovery with the operator.
These instructions do not confirm a live backup or authorize a live cutover.

## Community tools and staff access

The additive `20261210000000_community_tools` migration is required for this
release. Review all pending migrations, verify backups, and use the existing
approved rollout procedure before applying it to an existing database. Release
the bot and dashboard together. This migration creates no staff grants or quests
and pays no rewards. It copies the original community's hardcoded channel rules
into editable settings. Other servers start with unrestricted command channels
and empty media/reward exclusions.

Members can open **My account** to claim their daily reward and buy shop items.
Both use the existing economy transactions. Daily claims share the same Manila
day limit as `/daily`. Purchases confirm the price and save a request ID so a
lost reply can be retried without another charge. A retry retains the original
price even if the displayed catalog changes. Check history before selecting
**Prepare another purchase**. The bot must be online to check holdup eligibility;
members serving jail time cannot use these actions. Role purchases are delivered
through the recovery worker, normally within 30 seconds.

Open **Events and quests** from the account menu to RSVP, browse quests, and view
earned achievements. **Going + DM reminder** opts into a personal reminder;
ordinary RSVPs do not send DMs. The event's configured lead time applies, with
one saved reminder occurrence per event/member. Allow bot DMs. Cancelling an RSVP
stops its pending personal reminder; cancelling an event also stops its pending
channel and personal reminders. Sends already in progress may still arrive.
Capacity checks are transactional. Staff record attendance after an event starts.
Repeating the same attendance confirmation preserves its original timestamp.
Personal reminders and announcements each allow 100 active entries per owner or
server; event reminders and resumed entries share these limits. A server allows
20 active quests, including resumed quests. Expired quests cannot be resumed.

Administrators create events and quests under **Events and quests** in server
settings. Quests count activity recorded after creation: daily claims, rewarded
chat messages, coins contributed to community goals, or staff-confirmed event
attendance. Activity must have a wallet entry identifying the quest's server; activity from
other servers and old records with no server attribution do not count. Progress
is capped at the target. Attendance uses the event's server instead of a wallet
entry. Rewards default to zero. The form confirms the maximum coin budget
before creation. Each member claims once, and the configured maximum number of
claims limits the total reward budget. An achievement and its coin reward commit
together. Existing achievements and paid rewards remain recorded if a quest is
paused, an event is cancelled, or attendance is corrected later. Quest definitions
are fixed after creation; pause an old quest before creating a replacement.

Under **Channel rules and staff access**, administrators edit allowed command
channels, chat-reward exclusions, media-only channels, and their discussion
destination. The bot refreshes these rules within 30 seconds. Failed refreshes
skip rewards/moderation rather than using expired rules. Channel validation
requires destinations in the selected server.

The same page grants selected Discord roles access to announcements, giveaways,
shop administration, or events. No roles are granted access by default. Staff
use **Staff tools** in the account menu. Permission checks use current Discord
roles on every request, so revocation does not require a new login. Staff cannot
grant access, correct wallets, change economy policies, or configure quests.
Delegated shop staff can edit role-free catalog items, stock, and prices; only an
administrator may create or edit an item that grants a Discord role. Granting event access also
allows attendance records that may count toward administrator-configured quests.

**Service monitoring → Needs attention** combines announcement failures,
giveaway requests, coin/role recovery, and pending color-role delivery/expiry.
Personal reminder contents remain private to their owner. Review notes appear
in activity history; saving a note does not resend a message, move coins, or stop
automatic reconciliation. After checking Discord and coin history, administrators
can separately close failed or uncertain records with a reason; this stops their
automatic reconciliation and never resends or refunds them. Running attempts and
unfinished color-role entitlements cannot be closed from this inbox.
Only safe role operations offer a retry. Failed heist
role assignments are saved in the settlement transaction. Recovery checks the
current sentence before and after assigning a role so expired, superseded, or
bailed-out sentences are not reapplied.
When an old assignment may already have reached Discord, the same worker removes
the stale jail role instead of only closing its record. Both inline heist delivery
and recovery recheck after removal and restore a role required by a newer sentence.
An uncertain removal attempts to restore the role and leaves recovery unconfirmed.
Both queued bail recovery and the bail command preserve a role required by a
newer sentence. If a new sentence begins during Discord removal, they restore
the role before confirming that the older release is complete.
Expired `/bail` creates the same kind of saved release without charging coins.
Automatic expiry rechecks its observed deadline in a transaction and queues a
saved release; it never directly removes roles using an old snapshot. The role
worker checks the current sentence before and after removal. An unavailable
post-removal check triggers an attempt to restore the role and leaves the
release unconfirmed for retry or review. Missing jail timestamps preserve the
role for manual review. Current sentences created before durable jail delivery
use the configured inmate role when no saved jail-role action identifies it.

`node scripts/audit-postgres.cjs` exercises crew ordering, concurrent receipt
retries, jail eligibility across all four games, Wrapped capture and compaction,
and wallet reconciliation in a separate synthetic database with runtime grants.
The focused `game-lobbies` and `remaining-features` test files cover role delivery
and bail races, including uncertain Discord responses.

The monitoring page also shows queue depth, the oldest queued occurrence, and
each worker's last successful run. A missing/recently failed/stale worker report
is separate from service connectivity. These worker timestamps are recorded only
while the database/API is reachable. The independent incident monitor checks for
workers without a success in two minutes or queued deliveries over five minutes
old, using the existing 90-second sustained-failure alert policy. The economy page adds shared-wallet distribution, recent item
demand, activity by source, and the largest recent balance changes. Item demand
starts with purchases recorded by this release; old demand cannot be inferred.

Detailed Prisma query logging is off by default. Set `PRISMA_QUERY_LOG=true`
temporarily for diagnostics; protect these logs as private operational data.
Do not enable it routinely on production.

### Database audit safeguards

Shared-wallet baseline capture and read-only balance checks are documented in
[Wallet reconciliation](docs/wallet-reconciliation.md). Capture is an explicit
operator action; checks report discrepancies without repairing balances.

BBC Wrapped tracking and explicit lossless compaction are documented in
[BBC Wrapped data](docs/bbc-wrapped.md). This provides the data foundation and
private operator previews; it does not publish recaps or schedule compaction.

Migration `20261212000000_database_audit_fixes` adds indexes for guild wallet
reports and quest progress, protects history from updates/deletion/truncation,
and validates queue statuses and action types. It preserves balances and existing
history. Runtime grants keep replay identities protected while allowing refund
results to be updated. Wallet triggers and normal history inserts remain usable.
Financial routes now record available guild, actor, and event context, including
bot purchases and snipe refunds. Historical unattributed entries are not guessed
or rewritten. Quest pages batch progress and personal claims into two queries
after listing, preserving each quest's time window and guild scope.

For an existing database, use the approved migration process with a verified
backup and a maintenance window. Index builds and constraint validation take
locks and scan existing data. Unknown queue values make the entire migration
fail; review their actual outcomes rather than changing them to a guessed state.
Do not edit previously applied migrations or automatically resolve a failure.

Startup and recovery checks require the exact release migration set and matching
SQL checksums, allowing equivalent LF/CRLF line endings. A release with missing,
edited, unfinished, or unexpected migrations is refused. This checks recorded
history, not arbitrary manual schema drift. Roll back using a compatible release
and database recovery point; an older application cannot bypass the gate against
a newer schema.

## Local checks

Use Node.js 22 (22.13 or newer). The dashboard uses Next.js 16 with the Pages
Router, webpack, and React 18. React 18 remains supported in this version but
Next.js warns that a future major version will require React 19.

```powershell
npm ci
npx prisma generate
npm run check
npm run build --workspace bbc-bot
npm run build --workspace dashboard
```

`npm run check` runs type checks, dashboard lint, and offline regression tests.
Fixtures use synthetic data; the transport test starts its own loopback server.
CI runs these checks and both builds on Node.js 22. It does not deploy.

For migration and transaction checks, install PostgreSQL tools and run
`node scripts/audit-postgres.cjs`. Set `BOTLOG_POSTGRES_BIN` to their directory
if needed (the default is `C:/Program Files/PostgreSQL/15/bin`). The script
starts and removes a disposable cluster, applies all migrations, and checks
wallet history, replay protection, rollback, paging, item identity, settings,
giveaway requests, streak caps, community contributions, logged corrections,
overdue schedules, role recovery, and one-time starboard refunds. It ignores application database URLs and
does not load `.env`. It does not test a real Discord login or live messages.

Run `node scripts/legacy-retirement-postgres.cjs` to rehearse a populated legacy
database cutover. It checks approval gates, conflicts and transaction rollback,
safe backfills, archived values, compatible API responses, backup restore, and
retrying the explicit-target command. `node scripts/postgres-recovery-rehearsal.cjs`
checks full-schema backup/restore and migration startup gates. Both use and
remove their own disposable PostgreSQL clusters, without loading `.env`.

## Run the production release

User-facing errors explain the failed operation and how to proceed. See
[error handling](docs/user-facing-errors.md) for message boundaries, uncertain
outcomes, and the focused regression checks.

From the repository root, validate the release configuration using the path to your private manifest.

```powershell
node scripts/deployment.cjs check C:/private/botlog/releases.json production
```

After the production update is approved, apply the reviewed images to the existing Compose project and check their status.

```powershell
node scripts/deployment.cjs up C:/private/botlog/releases.json production --approved-start --approved-production-action
node scripts/deployment.cjs status C:/private/botlog/releases.json production
```

Open <http://127.0.0.1:3000> and sign in with a Discord account that owns the server or has Administrator permission. Use `logs` with the same manifest and environment to inspect startup. For an approved stop, use `stop` with `--approved-production-action`. To roll back a Docker release, run the approved `up` command with the previous manifest after checking that its images are compatible with the current database schema.

The dashboard checks its Prisma migration history at startup. Use
`/api/live` for recurring monitoring and `/api/health` for an on-demand
database check. Release the bot and dashboard together so both use the same
liveness route.
