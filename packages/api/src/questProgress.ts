import type { Prisma, Quest } from '@prisma/client';

export async function questProgress(tx: Prisma.TransactionClient, quest: Quest, userId: string) {
  const progress = await questProgressBatch(tx, [quest], userId);
  return progress.get(quest.id) ?? 0;
}

// One round trip for a whole page. Each quest retains its own time window and
// guild attribution; EXISTS prevents multiple wallet rows multiplying progress.
export async function questProgressBatch(tx: Prisma.TransactionClient, quests: Quest[], userId: string) {
  if (quests.length === 0) return new Map<string, number>();
  const now = new Date();
  const requested = JSON.stringify(quests.map(quest => ({
    id: quest.id, guildId: quest.guildId, metric: quest.metric, target: quest.target,
    startsAt: quest.startsAt, until: quest.endsAt && quest.endsAt < now ? quest.endsAt : now,
  })));
  const rows = await tx.$queryRaw<{ id: string; progress: bigint }[]>`
    WITH requested AS (
      SELECT * FROM jsonb_to_recordset(${requested}::jsonb) AS quest(
        id text, "guildId" text, metric text, target integer, "startsAt" timestamptz, until timestamptz)
    )
    SELECT quest.id, LEAST(quest.target::numeric, COALESCE(SUM(CASE
      WHEN quest.metric = 'CONTRIBUTIONS' THEN CASE WHEN operation.result->>'amount' ~ '^[0-9]{1,10}$'
        THEN (operation.result->>'amount')::numeric ELSE 0 END
      WHEN quest.metric = 'CHAT_REWARDS' THEN CASE WHEN operation.result->>'status' = 'awarded'
        AND operation.result->>'amount' ~ '^[0-9]{1,10}$' THEN
          CASE WHEN (operation.result->>'amount')::numeric > 0 THEN 1 ELSE 0 END ELSE 0 END
      ELSE CASE WHEN operation."eventId" IS NOT NULL THEN 1 ELSE 0 END END), 0))::bigint AS progress
    FROM requested quest LEFT JOIN "EconomyOperation" operation
      ON operation."userDiscordId" = ${userId}
      AND operation.kind = CASE quest.metric WHEN 'DAILY_CLAIMS' THEN 'daily_reward'
        WHEN 'CHAT_REWARDS' THEN 'message_reward' ELSE 'community_contribution' END
      AND operation."createdAt" >= quest."startsAt" AND operation."createdAt" <= quest.until
      AND EXISTS (SELECT 1 FROM "WalletEntry" wallet
        WHERE wallet."userDiscordId" = operation."userDiscordId" AND wallet.kind = operation.kind
          AND wallet."eventId" = operation."eventId" AND wallet."guildId" = quest."guildId")
    WHERE quest.metric <> 'EVENT_ATTENDANCE' GROUP BY quest.id, quest.target
    UNION ALL
    SELECT quest.id, COUNT(rsvp."eventId")::bigint AS progress
    FROM requested quest LEFT JOIN ("EventRsvp" rsvp JOIN "CommunityEvent" event ON event.id = rsvp."eventId")
      ON rsvp."userDiscordId" = ${userId} AND rsvp."attendedAt" >= quest."startsAt" AND rsvp."attendedAt" <= quest.until
      AND event."guildId" = quest."guildId" AND event.cancelled = false
    WHERE quest.metric = 'EVENT_ATTENDANCE' GROUP BY quest.id
  `;
  return new Map(rows.map(row => [row.id, Number(row.progress)]));
}
