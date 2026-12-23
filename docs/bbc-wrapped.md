# BBC Wrapped tracking and compaction

This is the data foundation for [BBC-49](https://linear.app/botlog/issue/BBC-49/bbc-wrapped),
not a published recap, dashboard screen, or Discord command. It captures the
agreed statistics, provides a private JSON preview, and compacts tracking facts
without losing their original information. Nothing runs on a schedule.

## Collection milestone for 2027

The immediate release goal is continuous collection before January 1, 2027
(Asia/Manila), with recap presentation deferred. Local implementation and test
results do not establish that production is collecting.

Production collection was enabled on December 22, 2026 at 14:34:35 Asia/Manila.
The two pending history-safeguards and Wrapped migrations were applied after a
fresh encrypted backup was downloaded and restored successfully in isolated
storage. Existing wallet and bank balance totals were unchanged. The matching
bot/API images are deployed, all eight capture triggers are enabled, and runtime
and backup permissions were verified. At the initial observation there were no
new wallet entries or economy receipts and no Wrapped facts; verification of
the first genuine production activity is still pending.

Accept collection only after the production migration ledger includes the
history-safeguards and Wrapped migrations, `WrappedCoverage` records the real
start time, and subsequent genuine activity creates attributed `WrappedEvent`
rows. Check this with read-only counts grouped by kind and server; do not create
financial activity in production just to test tracking. A quiet server can have
no new facts without indicating a failure.

Include the new tables in the existing database backup and restore verification.
Monitor collection growth and available storage throughout the year. Compaction
is an explicit maintenance action, not a prerequisite for capture, and this
release does not install a compaction schedule. Preserve the recorded coverage
start and any later collection gaps so the eventual recap can describe its
coverage honestly. Reconciliation baseline capture is a separate operation.

## Coverage and meanings

Tracking starts when migration `20261213000000_bbc_wrapped_tracking` is applied.
`WrappedCoverage` records that instant. Existing history is not guessed or
backfilled. A preview marks the year partial when tracking began after January 1
or the calendar year has not finished.
An existing wallet's first new change supplies an observed starting balance;
it does not establish its earlier high or earlier comeback history.

Calendar years and daily buckets use Asia/Manila. Daily claims belong to the
claimed day in their operation key, even if processing crosses midnight.
Attendance belongs to the event's start date, even if an administrator confirms
it later. Unmarking attendance, cancelling an event, or correcting its date
adjusts the original buckets, including after compaction. Pre-tracking attendance
is not subtracted from statistics that never included it.

| Agreed statistic | Tracked facts and summary |
| --- | --- |
| Reward earnings | Chat and daily reward amounts, starboard awards, quest reward amounts; opening cash, gifts, refunds and corrections are separate |
| Spending | Wallet changes classified by purchase, fee, fine, bail or contribution; game losses are also available in their own section |
| Shopping favorites | Per-user/per-item purchase counts, paid amounts and recorded item name |
| Generosity / favorite person to spoil | Voluntary transfer sender, recipient, count and amount; separate sent/received totals |
| Daily consistency | Manila claim dates, days claimed and longest consecutive streak within the selected year |
| Holdups | Leader, crew, victim, success, total and each person's share or penalty; victims' losses and compensation stay separate |
| Heists | Leader, crew, success, total, each person's payout and sentence seconds; zero-sentence failures still count as caught |
| Bail | Actual bail payments, once per sentence; sentenced time is not claimed to be time served |
| Robbery, coinflip and roulette | Resolved outcomes, involved members and actual amounts; blocked, cancelled and cooldown attempts are excluded |
| Partner in crime | Directed shared holdup/heist participation, outcomes and counts by game |
| Recurring rival | Opposite sides of resolved robberies/holdups, attack direction, stolen amounts and holdup compensation |
| Highest recorded balance | Ordered global wallet observations, including the before/after value of the first observation |
| Comeback | Largest later recovery from an earlier low in cumulative qualifying wallet changes; source breakdown and time span preserved |
| Contributions / goals | Goal, member and contribution amount; goal completion transitions |
| Quests / attendance | Claims, rewards and corrected attendance facts; an RSVP alone is not attendance |
| Server economy | Separate coins created/removed and bank incoming/outgoing amounts by source |
| Active days / month | Positive activity from rewards, shopping, sent transfers, games as a player, contributions, quests and attendance; passive victim/recipient activity is excluded |

The wallets are shared across servers. Balance highs and comeback observations
therefore describe the shared wallet; other statistics are scoped to the selected
server. Unattributed records stay unattributed. Staff changes, opening/closing
balances, unknown change types and direct unlabelled SQL corrections do not
contribute to organic comeback amounts. Highest recorded balance is the actual
observed value and can include a staff adjustment. Refunds are separate from
reward earnings but can contribute to a wallet recovery.

Group events count once in server totals and once for each involved player in
personal results. Pair counts are directional for personal lookups; a future
server pairing leaderboard must use one canonical ordering rather than add both
directions. Success-rate rankings should require at least five resolved attempts.
The preview provides underlying counts and wins, not presentation-ready rankings.
General message counts, voice hours, music history and message contents are not
tracked by this feature. A chat reward count must not be labelled total messages.

## Data flow

Database triggers write `WrappedEvent` in the same transaction as the source
change. Failed transactions leave no Wrapped facts. Replayed economy requests
return their original result and do not insert another source operation or fact.
Sources are wallet entries, economy operations and flows, purchases, quest claims,
attendance changes and completed goals. The capture keeps the participant and
outcome information needed for relationships and highlights, without copying
verbose item descriptions or response formatting into Wrapped facts.

The operator compactor processes a bounded batch under a database advisory lock:

1. Lock eligible staging rows in ID order.
2. Merge their facts into `WrappedDaily` and ordered `WrappedBalanceYear` state.
3. Store the exact Wrapped facts in a versioned gzip `WrappedArchive` with a
   SHA-256 digest, read it back, decompress it and verify the round trip.
4. Remove only those exact staging rows, in the same transaction as the archive
   and summary writes. Any failure rolls all of this back.

There is no maximum-ID checkpoint that could skip a transaction committing late.
Compactors are serialized, and repeated runs do not count already archived facts.
Corrections arrive as new signed facts and can adjust an older summary day.
Wallet observations use their ledger order, not a sort by clock timestamps.
Accumulated amounts and counts are stored as decimal strings backed by BigInt
calculations, avoiding JavaScript integer precision loss.

`EconomyOperation` receipts are never deleted. Large old result JSON can be gzip
compressed in place only when the compressed payload plus its query projection
is smaller than the existing stored JSON. Small results, including cooldown
receipts, stay as they are and are marked examined so they do not starve later
rows. The amount/status projection keeps current quest queries working. Replay
readers recover the original response; refund amendments clear the compressed
copy and replace the result normally. Decompression is limited to 16 MiB.

This compacts Wrapped staging and eligible replay payloads. It does **not** purge
or rewrite protected wallet history, economy flows, purchase history, robbery or
holdup cooldown records, administrator activity, quest claims, or pending delivery
and recovery state. Those remain available to their existing consumers. Storage
savings depend on the workload; summaries, archives and indexes also occupy space.
All new archive tables are part of the existing PostgreSQL backup/restore process.

## Explicit operator commands

First use the repository's approved migration process, with a verified backup and
a reviewed maintenance window. Applying the migration creates triggers and takes
schema locks. It does not compact existing records or perform a historical import.
Deploy matching application code before allowing receipt compaction: old readers
cannot decode compressed results. Old application/database rollback requires a
compatible pre-change recovery point, following the existing release procedure.

Put the exact reviewed database URL in a private text file outside the checkout.
Use the owner/operator role for compaction; `botlog_app` cannot delete staging or
modify archives and summaries. These commands never load `.env`, run migrations,
select a database automatically, or start services. They validate the exact release
migration history before proceeding. Do not point them at production without a
separately approved production maintenance action.

```text
node scripts/wrapped.cjs status --database-url-file=C:/private/reviewed-target.txt
node scripts/wrapped.cjs preview --database-url-file=C:/private/reviewed-target.txt --guild=REVIEWED_GUILD_ID --user=REVIEWED_USER_ID --year=2026
node scripts/wrapped.cjs preview --database-url-file=C:/private/reviewed-target.txt --guild=REVIEWED_GUILD_ID --year=2026
node scripts/wrapped.cjs compact --database-url-file=C:/private/reviewed-target.txt --approved-compact
```

The default cutoff is 90 days ago and the batch size is 200. Optional
`--before=PAST_ISO_TIMESTAMP` and `--batch-size=1..1000` select another reviewed
scope. Each invocation handles one batch and reports its counts; invoke again
to continue, until both `archivedEvents` and `examinedResults` are zero. Reduce
batch size if an archive exceeds 16 MiB or the transaction
exceeds its 30-second budget. Nothing is automatically deleted merely by age.

Preview combines committed summaries, verified archives and pending facts under
one read-only database snapshot. It is an operator inspection tool, not the final
Wrapped delivery API. It refuses more than 10,000 pending facts, 100,000 daily
rows, or 200,000 scanned event facts instead of returning partial statistics.
Choose a reviewed more-recent compaction cutoff to reduce staging; larger annual
reports require a paged/offline consumer of the preserved archives. Preview output
contains member statistics and should be kept private. Error output omits URLs,
credentials and raw database errors.

## Verification

```text
node --test scripts/wrapped.test.cjs
node scripts/audit-postgres.cjs
node scripts/populated-development.test.cjs
```

The PostgreSQL fixtures create and remove their own loopback clusters and use
synthetic data. They cover capture rollback, duplicate requests, crew versus
victim accounting, jail/bail semantics, compaction rollback and concurrency,
unchanged statistics before/after compaction, compressed response replays and
refunds, late attendance corrections, role isolation and archive backup/restore.
The populated upgrade checks old rows are preserved and no invented historical
Wrapped facts are created. These checks are not production rollout or capacity
evidence.
