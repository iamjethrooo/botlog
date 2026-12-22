# User-facing errors

Bot commands, dashboard screens, and API responses identify the operation that
failed and give a next step. Known failures distinguish timeouts, connection
failures, provider errors, missing Discord objects, permissions, and expired
controls. Unknown failures do not invent a cause.

`packages/node/userErrors.cjs` contains the shared error presentation helpers.
`UserFacingError` marks deliberately authored bot messages. The command error
listener exposes those messages and recognized Discord failures; arbitrary
exception messages remain private. The API formatter in
`packages/api/src/trpc.ts` removes stacks and replaces unexpected internal
exception messages. Dashboard components retain these API explanations and
provide contextual fallbacks for transport failures.

An error does not prove that an operation rolled back. Financial operations,
settings updates, giveaways, and deliveries can complete before a response is
lost. Their messages ask users to inspect the current result or history before
repeating the action. Error handling never automatically repeats an operation.

For example, `tsujiura` checks the fortune website's HTTP status before parsing
its HTML. A failed HTTP response explains that the website returned an error;
missing fortune text explains that the page format may have changed. Image
generation and Discord delivery failures have separate explanations. This does
not restore an unavailable provider or change the fortune source.

Run `node --test scripts/user-errors.test.cjs` for offline classification,
redaction, fortune-stage, and API formatter regression tests. The existing
command, API access, economy, giveaway, and dashboard checks cover the surrounding
behavior. These fixtures do not send real Discord messages or change Live data.

## December 22, 2026 release verification

The current candidate starts from the live game/jail-recovery release and adds
the error-message changes. The three game/jail integration files retain exactly
the live control flow. Dependencies, migration checksums, Discord acknowledgement
transport, webhook monitor, API routes and reconciliation helper were checked
against that baseline.

Both production image builds, dashboard TypeScript checks and lint, and 166
focused Node 22 regressions passed. The disposable PostgreSQL suite also passed,
including crew receipt retries, jail guards, Wrapped capture/compaction, wallet
reconciliation, runtime grants and backup/restore fixtures.

The exact packaged bot and API images passed an isolated HTTP/PostgreSQL test.
Compiled command listeners sent exactly one response for fresh, deferred and
already-replied interactions, autocomplete and text commands without exposing
raw exceptions. The sign-in page showed its intended explanation; API responses
preserved expected errors and removed unexpected database details and stacks.
The same fixture verified stale jail-role removal after bail, one charge per
sentence and role preservation when a newer sentence commits during removal.
Discord delivery was simulated; no test messages or financial activity were
created in production, and every dashboard error state was not exercised.

A fresh protected production backup was uploaded, independently restored and
verified before rollout. The previous bot/API image pair and private operator
configuration remain available for rollback. This release requires no migration
or dependency change and retains the existing persistent volumes.

The bot and dashboard/API were deployed together. Post-deployment checks verified
the running bot loads the shared error helper, both containers are healthy,
the API is ready and Discord, Redis and audio remain connected. Live wallet
reconciliation checked 327 wallets with zero mismatches.
