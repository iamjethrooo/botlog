# Botlog dashboard

This workspace contains the existing Next.js Pages Router dashboard, Discord OAuth, and the /api/trpc API backed by Prisma. It runs with the bot and Redis in the root Docker Compose stack; Neon PostgreSQL and Lavalink remain external. See the [root setup](../../README.md), [Docker evidence](../../docs/bbc21-docker.md), and [Windows deployment and recovery runbook](../../docs/bbc22-deployment-and-recovery.md).

The browser uses the loopback dashboard origin. The development OAuth origin is http://127.0.0.1:3001, with callback http://127.0.0.1:3001/api/auth/callback/discord. The prepared production Docker origin is http://127.0.0.1:3000, pending its exact production callback registration and BBC-28 approval. The bot and server-side requests inside Compose use http://dashboard:3000.

For local development, supply development-only values in the root .env; the root npm run dev copies them into this workspace. For Docker, place a filled copy of docker/dashboard.env.example outside the checkout. Compose injects the public and internal URLs; the runtime file supplies the intended Neon DATABASE_URL, Discord OAuth credentials, auth secret, and bot API token. No runtime shadow URL or database migration belongs in image build/startup.

Next.js 12.2.5 is retained pending the [BBC-24 compatibility assessment](../../README.md#compatibility-and-security-assessment-bbc-24-17-october-2026). The existing ESLint/Ajv loader failure is documented there; the verified Docker build skips lint while still typechecking.
