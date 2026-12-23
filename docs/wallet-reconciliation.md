# Wallet reconciliation

Reconciliation checks whether each shared wallet's current balance agrees with
its starting balance and recorded changes. It reports differences for an operator
to investigate. It never adjusts balances, inserts missing wallet entries or
replaces an existing baseline.

## Production status

Wallet reconciliation was enabled on December 22, 2026. The immutable baseline
was captured at 14:49:49 Asia/Manila after a fresh encrypted production backup
was downloaded, restored, and used for an isolated migration and reconciliation
rehearsal. Capture and migration preserved existing balances. The first live
read-only check covered 325 wallets and reported zero discrepancies in 21 ms.
The captured baseline was then backed up through the existing encrypted remote
workflow and restored into isolated storage. Its capture timestamp was unchanged,
and a full reconciliation of that restored backup also reported zero discrepancies.

The baseline accepts the balances at capture; it does not certify their earlier
history. The preflight found 251 wallets without retained wallet entries and no
current balance disagreeing with its latest recorded balance where history was
available. No historical entries were invented. Checks remain manual, with no
automatic balance correction, retry, alert destination, or timer installed.

This covers `User.cash` and `WalletEntry`, across all servers. Server banks and
thieves' banks are outside this check: they need their own complete movement
history before a reliable reconciliation can be built. BBC Wrapped archives and
replay-result compaction do not remove `WalletEntry` and do not affect this check.

## Operator commands

Migration `20261214000000_wallet_reconciliation` creates empty reconciliation
tables and protections. Applying it does not capture a baseline, change any
wallet or start a scheduled task. Review and apply migrations through the existing
release process; these commands never apply migrations themselves.

The tool requires an explicit PostgreSQL connection URL in a private file. It
never selects its target from `.env` or falls back to `DATABASE_URL`. Protect the
file and report output with operator-only permissions; reports contain Discord
IDs and balances.
Use a disposable development or restored database for rehearsal. These examples
are instructions for a later, separately approved operation, not a production
rollout performed by this change.

```powershell
# Capture once, after reviewing the target and accepting its starting balances.
node scripts/reconciliation.cjs baseline --database-url-file=C:/private/dev-db-url.txt --approved-baseline

# Read-only check of every wallet, including deleted wallets with retained history.
node scripts/reconciliation.cjs check --database-url-file=C:/private/dev-db-url.txt

# Save an immutable summary as operator evidence; balances remain unchanged.
node scripts/reconciliation.cjs check --database-url-file=C:/private/dev-db-url.txt --record

# Inspect one wallet or reduce the number of reported differences.
node scripts/reconciliation.cjs check --database-url-file=C:/private/dev-db-url.txt --user=123456789012345678 --limit=10
```

Both commands verify the exact local migration names and checksums against the
target database before operating. Capture and `--record` need an operator role
with write access to the reconciliation tables. The runtime `botlog_app` role has
read access only; it can run the default check but cannot establish a baseline or
save reports. Existing wallet recording continues under that role.

Capture requires `--approved-baseline` because it permanently accepts current
balances as the starting point. Review suspicious balances first. A successful
capture returns `created: true`; later invocations return the same capture with
`created: false`. They never reset or extend it. There is no reset command.

Check exits with code **0** for no discrepancies, **2** for discrepancies, or
**1** for an invalid request or failure. A missing baseline is a failure, not a
healthy result. A requested member with no wallet, baseline or retained history
also fails. An empty database with an explicitly captured baseline reports zero
checked wallets. Database errors are redacted in the CLI; use protected operator
diagnostics to investigate connection, permission or migration failures.

## How balances are compared

For every identity present in current wallets, retained wallet history or the
baseline, capture stores:

| Value | Meaning |
| --- | --- |
| Starting balance | Current `User.cash`, or zero for a deleted wallet |
| Starting ledger total | Sum of all its `WalletEntry.delta` values visible at capture |
| Starting entry count | Number of those visible ledger entries |
| Active | Whether a `User` existed at capture |

The capture metadata stores its time, PostgreSQL snapshot description and counts.
Balances and ledger totals are read in one SQL statement so they share one
consistent view even while payments commit. Concurrent captures serialize, and
anchors and metadata commit together. Database protections reject changes,
deletion and truncation of the baseline, reject adding anchors after capture,
and prevent anchors from committing without capture metadata.

The check uses:

```text
expected balance = starting balance + current ledger total - starting ledger total
difference       = current balance - expected balance
```

For example, an older wallet has 1,000 coins but only 200 coins of recorded
history when captured. Later it spends 75 and receives 10. Its ledger total
becomes 135, so the expected balance is `1000 + 135 - 200 = 935`. A stored
balance of 940 produces a difference of `5`. The older missing history is
accepted at capture; it is not invented or treated as a new deposit.

New identities have a zero starting balance and ledger total. Their opening
balance is recorded by the existing wallet trigger. Deleted wallets have a
current balance of zero, and their retained history is still checked. Deleting
and recreating a wallet under the same Discord ID keeps the original anchor
and all of that identity's ledger movements.

The tool deliberately does not use the largest ledger ID or a timestamp as a
cutoff. A transaction can allocate a lower ID, remain uncommitted during capture,
and commit afterward. Comparing cumulative totals includes that later change.
Checks use a consistent database snapshot, so concurrent legitimate payments
do not create differences from reading balances and history at separate times.

## Reading a report

Reports include capture/check times, checked and active wallet counts, the total
number of discrepant wallets, and a sorted sample of differences. Monetary values
and counts use decimal strings to preserve large integer values. `difference`
can be positive or negative. A wallet may have more than one reason:

| Reason | What it means |
| --- | --- |
| `balance_mismatch` | Its stored balance differs from the formula above |
| `history_missing` | Fewer ledger rows remain than were present at capture, even if removed movements net to zero |
| `missing_opening_history` | A new active identity has no baseline and no ledger entries, including a zero-balance wallet |

`--limit` accepts 1–100, default 100. It limits the returned sample, not the scan
or discrepancy count. `truncated: true` means more wallets need investigation;
use `--user` to inspect any specific identity. A scoped report is evidence only
for that identity, not the whole database.

The default check is a read-only transaction. `--record` saves an immutable
`WalletReconciliationRun` containing the snapshot, scope, counts, sample and
truncation flag, and returns its `runId`. Saving evidence is optional to avoid
creating unnecessary operational history. Saved runs and baseline tables are
included in ordinary database backups and protected from runtime writes and
ordinary update/delete/truncate operations. No pruning job is installed.

## Limits and investigation

The baseline is a trusted starting point, not proof that earlier balances were
correct. This is a balance check, not a cryptographic integrity audit: equal-net
ledger substitutions, coordinated balance/history changes, or losses masked by
enough new rows may escape detection. Superusers can bypass database protections.
Keep restricted roles, backups and existing audit safeguards in place.

A full check aggregates retained wallet history. It has a 30-second transaction
budget and does not run on bot startup or the payment path. Measure it on a
representative restored database before choosing any operational schedule.
There is no automatic retry, alert delivery or scheduled reconciliation here.

When a difference appears, preserve a report, confirm its scope and inspect the
wallet's entries and related operation receipts. Do not recapture to make the
report green. Any correction of persistent data needs its own reviewed decision,
backup and explicit approval. Rehearse restore before considering a correction.

## Operational cadence

Keep checks manual for now. Run a check after restoring a backup, after deploying
an economy change, after an approved balance correction, and when investigating
an unexpected balance. Save a report with `--record` when a discrepancy needs
investigation; ordinary healthy checks need not create database history.

A daily check during a quiet period is a reasonable future option after measuring
a recent restored database on hardware comparable to the deployment. No recent
backup was available during the initial December 14 review, so the synthetic results below do not
establish that schedule's impact. An unattended job also needs a private explicit
target, a defined operator destination for failures and discrepancies, and a
policy for overlapping runs. The December 22 rollout measured a full check on a
recent restored production backup at 20 ms with 325 wallets, using the packaged
Node 22 runtime. That quiet-server sample does not establish behavior under
concurrent payment load or justify an unattended schedule. No timer, recurring
chat task or alert delivery has been installed. These decisions should be settled
before enabling a schedule.

## Performance rehearsal

Run `node scripts/reconciliation-benchmark.cjs` to reproduce the scale rehearsal.
It creates 10,000 synthetic wallets and 1,010,000 ledger entries, captures a
baseline, makes a compressed backup and restores it into a second disposable
database. It checks balances before and after concurrent payments, then verifies
that 100 deliberately altered wallets produce 100 discrepancies while returning
only the requested ten-row sample. It never connects to an existing database or
reads an existing backup. All generated databases and the archive are removed.

Measured on December 14, 2026, with PostgreSQL 15.14, Node.js 24.22.0, a Ryzen 7
5700X, and 31.93 GiB of system memory. PostgreSQL used 128 MB shared buffers,
4 MB work memory and up to two parallel workers per gather. The restored database
was about 221 MiB; the compressed archive was about 5.4 MiB.

| Measurement | Observed time |
| --- | --- |
| Initial baseline capture | 960 ms |
| Backup / restore | 1.66 s / 9.97 s |
| First check after restore, before `ANALYZE` | 397 ms |
| Full checks after `ANALYZE`, five samples | 318 ms median; 602 ms maximum |
| Single-wallet checks, five samples | 146 ms median; 148 ms maximum |
| Full checks alongside payments, five samples | 513 ms median; 543 ms maximum |
| Two-wallet payment transactions alone, 30 samples | 3.76 ms median; 28.27 ms maximum |
| Two-wallet payment transactions during checks, 30 samples | 5.05 ms median; 63.19 ms maximum |
| Check with 100 discrepancies and a ten-row sample | 561 ms |

All consistency assertions passed, and the read-only checks saved no reports.
These are local synthetic measurements, not a production benchmark or latency
guarantee. The desktop has more resources than the documented deployment target,
and its Node version differs from the project's Node 22 target. The first restored
read can benefit from operating-system caches; it is not a cold-disk measurement.
Historical fixture entries omit Wrapped staging capture during bulk loading,
and the data has a uniform distribution that cannot reproduce real usage skew,
server contention or network latency. Single-wallet scope limits the result,
but it does not promise a proportional reduction in scan cost. The concurrent
payment measurements reinforce keeping checks outside the payment path.

Before release, repeat with a recent restored database, matching runtime and
hardware, refreshed planner statistics, representative payment load and a
backup of the rehearsal results. Do not infer production capacity from these
five-sample checks.

## Verification

```powershell
node --test scripts/reconciliation.test.cjs
node scripts/audit-postgres.cjs
node scripts/populated-development.test.cjs
node scripts/postgres-recovery-rehearsal.cjs
node scripts/reconciliation-benchmark.cjs
```

The PostgreSQL scripts create disposable local clusters with synthetic data;
they do not accept an existing database URL or use connection settings from
`.env`. They require native PostgreSQL tools, defaulting to
`C:/Program Files/PostgreSQL/15/bin` (override
`BOTLOG_POSTGRES_BIN` if needed). Coverage includes capture rollback, concurrent
payments and captures, incomplete legacy history, wallet lifecycle, deliberate
drift, missing history, permissions, immutable evidence, populated migration
preservation and backup/restore. Trigger bypasses used for corruption tests are
confined to those disposable fixtures.
