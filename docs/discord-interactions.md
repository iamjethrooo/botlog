# Discord acknowledgement transport

Discord slash commands need an initial response within three seconds. Earlier
development tests observed intermittent `10062` errors even when the handler
started its acknowledgement promptly. The transport investigation found that
cold DNS and connection attempts could consume most of that response window.

`packages/bot/src/lib/discordRest.ts` creates a dispatcher for the bot's Discord
REST client. It selects IPv4 through normal DNS resolution and permits idle
connection reuse for up to 60 seconds, subject to server closure. TLS hostname
and certificate verification remain enabled. Other HTTP clients and global DNS
settings are unchanged. The current Undici 6.29.2 dependency is retained.

The dispatcher is installed in `ExtendedClient`. Command settlement and retry
behavior are unchanged. A timeout can still exceed Discord's deadline; the fix
does not suppress errors or repeat uncertain financial operations.

## Verification

Run `node --test scripts/discord-rest.test.cjs`. The tests exercise the actual
Discord REST SDK against a loopback HTTP fixture and verify IPv4 selection,
connection reuse after 4.5 idle seconds, and constructor wiring. The constructor
fixture supplies a synthetic startup secret and restores its previous value.

On December 22, 2026, both tests passed under Node 22.24.0, and the production
bot image built successfully from the current release plus the scoped change.
These checks do not establish that real slash commands passed.

Before deployment, use the allowlisted development Discord application with
disposable PostgreSQL, Redis, API and bot resources. Exercise real daily and bail
slash commands at startup, repeatedly, and after an idle interval longer than
60 seconds. Record gateway receipt, first request bytes and callback status.
Confirm exactly one daily payout and bail charge, healthy wallet reconciliation,
role release, unchanged command registrations and complete fixture cleanup.

The fixture creates one private development channel and one temporary
role with zero permissions. Only the test participant's daily/bail interactions
and that role's delivery are allowed through the runtime REST guard. Production
credentials and databases are excluded.

On December 22, 2026, the explicitly approved real development retest passed on
the packaged Node 22 candidate. Three daily requests and one bail request all
received HTTP 204 and displayed their final replies. Gateway receipt to first
request bytes took 31–183 ms; complete acknowledgements took 512–660 ms. One
request followed 84.8 seconds without an interaction.

The synthetic account received one 100-coin daily payout and paid bail once for
110 coins. Its final balance was 990, its temporary role was removed, and wallet
reconciliation reported no discrepancies. Command registrations were unchanged.
The final run had no blocked out-of-scope REST writes. All disposable channels,
roles, containers, networks, storage and credentials were removed before the
production deployment step. These four successful requests are bounded release
evidence, not a guarantee against future network outages or missed deadlines.

After the passing retest and complete cleanup, the candidate bot image was
deployed to production. The API image, database schema, Wrapped coverage and
wallet baseline were retained. Production bot/API, Discord, Redis and audio
health passed; the post-deployment wallet check covered 325 wallets with zero
discrepancies. The previous bot image and private rollback manifest are retained.
