# Botlog dashboard

This workspace contains the Next.js Pages Router dashboard, Discord OAuth, and the `/api/trpc` API backed by Prisma. It runs with the bot and Redis in the root Docker Compose stack. Neon PostgreSQL and Lavalink are external services. See the [production setup](../../README.md).

The development OAuth callback is `http://127.0.0.1:3001/api/auth/callback/discord`. The production Docker callback uses port `3000`. The bot and server-side requests inside Compose use `http://dashboard:3000`.

For local development, supply development-only values in the root .env; the root npm run dev copies them into this workspace. For Docker, place a filled copy of docker/dashboard.env.example outside the checkout. Compose injects the public and internal URLs; the runtime file supplies the intended Neon DATABASE_URL, Discord OAuth credentials, auth secret, and bot API token. No runtime shadow URL or database migration belongs in image build/startup.

## Administrator workflows

The server header holds the server switcher and a service-status link. Overview starts with delivery and recovery records that need attention, followed by quick actions, the latest five changes, and compact feature status. **View full activity** opens the existing filters and paged history. Failed checks show an unknown status rather than an all-clear message. Delivery records and shared-economy shortcuts appear for the configured shared-economy server; other servers keep their command, welcome-message, and voice-room shortcuts.

Navigation groups tools under **Features**, **Economy**, and **Administration**. The current page's group opens automatically. Setup separates required administrator settings, optional features, and operator-only runtime configuration.

Staff access, shop role rewards, and setup use searchable role selectors. Channel rules use searchable checkbox lists, so selecting several channels does not require keyboard modifiers. Unavailable saved selections remain visible until explicitly changed. Staff grants display role names and existing permissions; clearing all permissions explicitly revokes that role's access after confirmation.

Settings editors for command permissions, welcome messages, channel rules, staff access, shop items, schedules, shared setup, daily rewards, streak rules, and service alerts provide **Save** and **Discard changes** controls. Edits survive background data refreshes and failed saves. Leaving a dirty page, switching servers, or replacing an item, schedule, or staff-role draft prompts before discarding it. Refreshing or closing the page uses the browser's native unsaved-change warning. Drafts are held in memory and are not restored after leaving or reloading.

Recovery review dialogs show the selected record and explain whether automatic reconciliation will stop. A review note of 5–500 characters is required. Saving a note or resolving a record does not resend messages, change roles, or move coins. Safe role retries and logged wallet corrections retain their existing API checks and request identities.

## Checking dashboard changes

Run `npm run test:browser` from the repository root. It mounts the real React components against in-memory API responses and checks existing member/staff flows plus named selection, draft protection, save failures, activity expansion, unknown status, setup separation, and recovery resolution. It does not load `.env`, sign in, or contact Discord or application databases. Set `BOTLOG_BROWSER_BIN` if Chromium is not at one of the script's standard Windows paths.

For a visual preview with sample data, run `node scripts/dashboard-usability.cjs --serve` and open `http://127.0.0.1:3217/?screen=overview`. Other preview screens include `configuration`, `shop`, `setup`, `welcome`, and `operations`. The preview uses the repository's components and Tailwind styles with simulated responses; it does not verify live authentication, Discord delivery, or database writes. Stop it with Ctrl+C.
