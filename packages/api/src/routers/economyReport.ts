import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { discordEventId } from "../economy";
import { requireGuildManager, requireEconomyManager } from "../guildAccess";
import { economyInteger, economyTransaction } from '../economy';
import { recordDashboardActivity } from '../dashboardActivity';
import { t } from "../trpc";

const weekMs = 7 * 24 * 60 * 60 * 1000;
const manilaOffset = 8 * 60 * 60 * 1000;

function startOfWeek(now: Date) {
  const local = new Date(now.getTime() + manilaOffset);
  const daysSinceMonday = (local.getUTCDay() + 6) % 7;
  local.setUTCDate(local.getUTCDate() - daysSinceMonday);
  local.setUTCHours(0, 0, 0, 0);
  return local.getTime() - manilaOffset;
}

type WeeklyFlow = {
  bankBalance: number;
  firstRecorded: Date | null;
} & ({
  week: string;
  kind: string;
  created: bigint;
  removed: bigint;
  bankIn: bigint;
  bankOut: bigint;
} | { week: null });

export const economyReportRouter = t.router({
  insights: t.procedure.input(z.object({ guildId: discordEventId })).query(async ({ ctx, input }) => {
    await requireEconomyManager(ctx, input.guildId);
    const since = new Date(Date.now() - 7 * 86400000);
    const [distribution, purchases, activity, largeChanges, firstPurchase] = await Promise.all([
      ctx.prisma.$queryRaw<{ wallets: bigint; total: bigint; positive: bigint; topTen: bigint; median: number }[]>`
        SELECT COUNT(*)::bigint AS wallets, COALESCE(SUM(cash::bigint),0)::bigint AS total,
          COALESCE(SUM(GREATEST(cash,0)::bigint),0)::bigint AS positive,
          COALESCE((SELECT SUM(cash::bigint) FROM (SELECT cash FROM "User" WHERE cash > 0 ORDER BY cash DESC LIMIT 10) top_wallets),0)::bigint AS "topTen",
          COALESCE(PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY cash),0) AS median FROM "User"`,
      ctx.prisma.itemPurchase.groupBy({ by: ['itemId','itemName'], where: { guildId: input.guildId, createdAt: { gte: since } },
        _count: { _all: true }, _sum: { paid: true }, orderBy: { _count: { itemId: 'desc' } }, take: 10 }),
      ctx.prisma.walletEntry.groupBy({ by: ['kind'], where: { guildId: input.guildId, createdAt: { gte: since } },
        _count: { _all: true }, _sum: { delta: true }, orderBy: { kind: 'asc' } }),
      ctx.prisma.$queryRaw<{ id: bigint; userDiscordId: string; delta: bigint; kind: string; createdAt: Date }[]>`
        SELECT id, "userDiscordId", delta, kind, "createdAt" FROM "WalletEntry"
        WHERE "guildId" = ${input.guildId} AND "createdAt" >= ${since}
        ORDER BY ABS(delta) DESC, id DESC LIMIT 10`,
      ctx.prisma.itemPurchase.findFirst({ where: { guildId: input.guildId }, orderBy: { createdAt: 'asc' }, select: { createdAt: true } }),
    ]);
    return { distribution: distribution[0], purchases, activity, largeChanges, firstPurchaseAt: firstPurchase?.createdAt ?? null, since, asOf: new Date() };
  }),
  settings: t.procedure.input(z.object({ guildId: discordEventId })).query(async ({ ctx, input }) => {
    await requireEconomyManager(ctx, input.guildId);
    const setting = await ctx.prisma.setting.findUnique({ where: { settingKey: 'dailyReward' } });
    return { dailyReward: Number(setting?.settingValue ?? 0) };
  }),
  saveSettings: t.procedure.input(z.object({ guildId: discordEventId, dailyReward: economyInteger.nonnegative() }))
    .mutation(async ({ ctx, input }) => {
      await requireEconomyManager(ctx, input.guildId);
      return economyTransaction(ctx.prisma, async tx => {
        const policy = await tx.economyPolicy.findUnique({ where: { guildId: input.guildId } });
        if (policy && input.dailyReward > policy.dailyRewardCap) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Raise the daily reward cap before increasing the base reward.' });
        const before = await tx.setting.findUnique({ where: { settingKey: 'dailyReward' } });
        await tx.setting.upsert({ where: { settingKey: 'dailyReward' },
          create: { guildId: input.guildId, settingKey: 'dailyReward', settingValue: String(input.dailyReward) },
          update: { settingValue: String(input.dailyReward) } });
        await recordDashboardActivity(tx, ctx.session, input.guildId, { kind: 'ECONOMY_SETTINGS',
          before: { dailyReward: Number(before?.settingValue ?? 0) }, after: { dailyReward: input.dailyReward } });
        return { dailyReward: input.dailyReward };
      });
    }),
  history: t.procedure.input(z.object({ guildId: discordEventId, userId: discordEventId,
    cursor: z.string().regex(/^\d+$/).optional(), limit: z.number().int().min(1).max(100).default(25) }))
    .query(async ({ ctx, input }) => {
      await requireEconomyManager(ctx, input.guildId);
      const entries = await ctx.prisma.walletEntry.findMany({
        where: { userDiscordId: input.userId, ...(input.cursor ? { id: { lt: BigInt(input.cursor) } } : {}) },
        orderBy: { id: 'desc' }, take: input.limit + 1,
      });
      const more = entries.length > input.limit;
      const page = entries.slice(0, input.limit);
      return { entries: page, nextCursor: more ? page.at(-1)!.id.toString() : undefined };
    }),
  weekly: t.procedure
    .input(z.object({ guildId: discordEventId }))
    .query(async ({ ctx, input: { guildId } }) => {
      await requireGuildManager(ctx, guildId);

      const asOf = new Date();
      const currentWeek = startOfWeek(asOf);
      const earliestWeek = currentWeek - 7 * weekMs;
      // One statement gives the totals and bank balance the same database snapshot.
      const totals = await ctx.prisma.$queryRaw<WeeklyFlow[]>`
        WITH weekly AS (
          SELECT DATE_TRUNC('week', "createdAt" AT TIME ZONE 'Asia/Manila')::date::text AS week,
            kind,
            SUM(GREATEST("supplyDelta", 0))::bigint AS created,
            SUM(GREATEST(-"supplyDelta", 0))::bigint AS removed,
            SUM(GREATEST("bankDelta", 0))::bigint AS "bankIn",
            SUM(GREATEST(-"bankDelta", 0))::bigint AS "bankOut"
          FROM "EconomyFlow"
          WHERE "guildId" = ${guildId}
            AND "createdAt" >= ${new Date(earliestWeek)} AND "createdAt" <= ${asOf}
          GROUP BY 1, 2
        )
        SELECT guild.bank AS "bankBalance",
          (SELECT "createdAt" FROM "EconomyFlow"
            WHERE "guildId" = guild.id AND "createdAt" <= ${asOf}
            ORDER BY "createdAt" LIMIT 1) AS "firstRecorded",
          weekly.*
        FROM "Guild" guild
        LEFT JOIN weekly ON TRUE
        WHERE guild.id = ${guildId}
      `;
      const guild = totals[0];
      if (!guild) throw new TRPCError({ code: "NOT_FOUND", message: "Botlog could not find saved settings for this server. Ask an administrator to review its setup." });

      const { firstRecorded, bankBalance } = guild;
      const weeks = Array.from({ length: 8 }, (_, index) => {
        const start = earliestWeek + index * weekMs;
        const week = new Date(start + manilaOffset).toISOString().slice(0, 10);
        const sources = totals.flatMap(row => row.week === week ? [{
          kind: row.kind, created: row.created, removed: row.removed, bankIn: row.bankIn, bankOut: row.bankOut,
        }] : []);
        return {
          week,
          recorded: firstRecorded !== null && firstRecorded.getTime() < start + weekMs,
          partial: firstRecorded !== null && firstRecorded.getTime() >= start &&
            firstRecorded.getTime() < start + weekMs,
          created: sources.reduce((sum, source) => sum + source.created, BigInt(0)),
          removed: sources.reduce((sum, source) => sum + source.removed, BigInt(0)),
          bankIn: sources.reduce((sum, source) => sum + source.bankIn, BigInt(0)),
          bankOut: sources.reduce((sum, source) => sum + source.bankOut, BigInt(0)),
          sources,
        };
      });
      return { bankBalance, firstRecorded, asOf, weeks };
    }),
});
