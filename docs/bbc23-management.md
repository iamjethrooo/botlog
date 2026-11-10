# BBC-23 — Guild and command management

Implementation in the current uncommitted working tree, 17 October 2026 (Asia/Manila). No deployment, commit, or production Discord change was performed. The explicitly approved development smoke test performed temporary development Discord and database writes; command, permission, and hub state was restored afterward.

## Scope decisions

- BBC-23 originally retained the owner-only guild selection boundary. The administrator access update below expands that boundary. The guild landing page remains a simple route to Commands and Temporary Channels.
- Retain temporary-channel controls because the bot still has an active temporary-channel listener. Hub creation now rejects a guild with stored hub IDs, rolls back a category if later creation fails, and reports any cleanup failure with channel IDs. Deletion awaits voice-channel deletion, category deletion and the database update; retries accept already absent channels. A failed step cannot show success.
- The welcome-message page and API remain outside BBC-23. Comprehensive API authorization remains BBC-25.

## Command behavior

The bot's default registration code uses a guild ID, but the isolated development app's actual Discord state currently has **0 guild commands and 86 global commands**. The dashboard now combines guild and global commands available to the selected guild. A same-name/type guild registration wins over a global registration. Command details resolve their matching scope. Permission GET/PUT remain guild-context operations for either command scope, per [Discord's command documentation](https://docs.discord.com/developers/docs/interactions/slash-commands).

Only the 18 music commands currently carrying the bot's `isCommandDisabled` precondition expose a dashboard toggle. The API independently rejects toggles for other commands or IDs not registered for the selected guild. Music playback itself is already broken and belongs to BBC-27; this work does not repair it.

Permission edits preserve user/channel overrides when changing role rules. A read-only development GET returned 404 with Discord code 10066 (`Unknown application command permissions`) for an existing global command's command-specific permissions with a valid OAuth token. For a command first confirmed to be registered for the guild, only that specific code is treated as no explicit overrides; missing command IDs and other Discord 404 responses still fail. Discord 401, 403, 429, network and invalid-response errors propagate to the dashboard with operation/status context. The owner page and command pages show failures rather than indefinite loading or false success.

## Focused evidence

- `node --test scripts/bbc23-management.test.cjs`: 8 passed, 0 failed. Isolated fixtures cover combined command visibility and scope precedence; supported/unsupported toggles; global/guild detail paths; 401/403/404/429/network failure handling; empty permission overrides; preservation of user/channel permissions; hub completion, duplicate prevention and partial-create rollback.
- `npx tsc --noEmit -p packages/dashboard/tsconfig.json`: passed. This type check includes the shared API source imported by the dashboard.
- `node scripts/bbc23-dev-read.cjs`: read-only isolated development app/guild identity checks passed. Real Discord GET returned 0 guild commands and 86 global commands; one global command detail returned 200 and its command-specific permissions returned 404. The existing development OAuth account token was unexpired. The script confirms the bot belongs only to the development guild and its app/guild/database differ from the production checkout. No token value was printed.
- BBC-20's approved real development OAuth/login and bot/API connectivity evidence is reused. BBC-21/22's isolated development startup, loopback and recovery evidence is reused. Their unrelated suites were not rerun.

## Approved development browser smoke

The owner explicitly approved the isolated smoke test, OAuth authorization, and deletion of the two temporary development hub channels. The dashboard was served on `127.0.0.1:3001` with development credentials and used the approved `jehbol` identity. Discord OAuth completed; the account and session records were renewed. The owner-only guild picker showed the isolated Botlog Support Server, and the guild page reached Commands and Temporary Channels.

The Commands page showed the 86 real global registrations under the selected guild. Unsupported commands showed “Toggle unavailable.” The supported `/play` toggle was turned off, remained off after a page refresh, and was turned back on. The global `/play` detail loaded, displayed empty explicit overrides, saved an @everyone allow override, and showed “Permissions updated!” The exact temporary override was then removed by `scripts/bbc23-dev-restore-permissions.cjs`, which verified the test record before and after the write. A fresh read-only Discord permission inventory returned zero explicit records and the original 404/code 10066 response.

The Temporary Channels page created a development category and voice channel, showed enabled state after refresh, then reported “Temporary channels disabled” after the approved deletion. Discord GET returned 404 for both created channel IDs. `scripts/bbc23-dev-read.cjs` confirmed no stored hub IDs, no disabled commands, and no explicit command permission records. Opening a nonexistent command detail URL displayed “Command is not registered for this guild” instead of loading forever.

The OAuth account token was renewed as part of the approved login, and a development login session may remain until expiry. Those authentication records were not restored to their pre-smoke values. The command, permission, and hub state was restored. No production settings or registrations were touched.
## Dashboard access for server administrators

The dashboard lists servers where the signed-in Discord account is the owner or
has the Administrator permission. Command management and temporary-channel hub
management check the account’s current Discord permissions on the server before
acting. A role name or the Manage Server permission alone does not grant access.

Sign in with the Discord account that has Administrator permission on the
server, then select that server on the dashboard. The bot must already be
registered for the server in Botlog to open its management pages. The dashboard
uses the existing Discord OAuth grant and database. Individually selected users
are a separate future access policy.
