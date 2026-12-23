import { boundedArray } from '../boundedArray';
import { gameplayResponse } from '../gameplayResponse';
import { botProcedure, t } from "../trpc";
import { z } from "zod";
import { TRPCError } from '@trpc/server';
import { cooldownDate, dailyRewardWindow, discordEventId, economyError, economyInteger, economyOperation, economySetting, economySettings, economyTransaction, epochMillisText, recordEconomyFlow } from "../economy";

const walletAdjustment = z.object({ id: z.string(), cash: economyInteger, guildId: discordEventId.optional() });

export const userRouter = t.router({
  adjustWallet: botProcedure
    .input(z.object({ eventId: discordEventId, guildId: discordEventId, actorId: discordEventId,
      id: discordEventId, name: z.string().min(1).max(100), cash: economyInteger, initialize: z.boolean().default(true) }))
    .mutation(async ({ ctx, input }) => {
      const result = await economyOperation(ctx.prisma, `${input.eventId}:${input.id}`, 'staff_adjustment', input.id, async tx => {
        const existing = await tx.user.findUnique({ where: { discordId: input.id } });
        if (!existing && !input.initialize) return { amount: input.cash, balance: null, skipped: true,
          initialize: input.initialize, guildId: input.guildId, actorId: input.actorId };
        const starting = existing ? 0 : await economySetting(tx, 'startingCash');
        if (!economyInteger.safeParse(starting).success) economyError('The starting balance setting is invalid. Ask an administrator to correct it before using this feature.');
        const user = await tx.user.upsert({ where: { discordId: input.id },
          create: { discordId: input.id, name: input.name, cash: starting + input.cash },
          update: { cash: { increment: input.cash } }, select: { cash: true } });
        await recordEconomyFlow(tx, input.guildId, 'starting_cash', { supply: starting });
        await recordEconomyFlow(tx, input.guildId, 'wallet_adjustment', { supply: input.cash });
        return { amount: input.cash, balance: user.cash, skipped: false, initialize: input.initialize, guildId: input.guildId, actorId: input.actorId };
      }, { guildId: input.guildId, actorDiscordId: input.actorId });
      if (result.amount !== input.cash || result.guildId !== input.guildId || result.actorId !== input.actorId || result.initialize !== input.initialize) {
        throw new TRPCError({ code: 'CONFLICT', message: 'This adjustment was already recorded with different details.' });
      }
      return result;
    }),
  claimDaily: botProcedure
    .input(z.object({ eventId: z.union([discordEventId, z.string().uuid()]), guildId: discordEventId, userId: discordEventId, name: z.string().min(1).max(100) }))
    .mutation(async ({ ctx, input }) => {
      const configured = await ctx.prisma.setting.findUnique({ where: { settingKey: 'dailyReward' } });
      if (!configured || configured.settingValue === '0') return { status: 'disabled' as const };
      const { day, nextClaimAt } = dailyRewardWindow();
      const result = await economyOperation(ctx.prisma, `${input.userId}:${day}`, 'daily_reward', input.userId, async tx => {
        const base = await economySetting(tx, 'dailyReward');
        if (!economyInteger.safeParse(base).success || base <= 0) economyError('Daily rewards are disabled or misconfigured.');
        const policy = await tx.economyPolicy.findUnique({ where: { guildId: input.guildId } });
        const previous = await tx.dailyStreak.findUnique({ where: { userDiscordId: input.userId } });
        const yesterday = new Date(Date.parse(day + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
        const streakDays = previous?.lastDay === yesterday ? Math.min(previous.days + 1, 2147483647) : 1;
        const bonus = policy?.streakEnabled ? Math.min(streakDays - 1, policy.streakLimit) * policy.streakBonus : 0;
        const amount = Math.min(base + bonus, policy?.dailyRewardCap ?? 2147483647);
        if (!economyInteger.safeParse(amount).success || amount <= 0) economyError('Daily reward limits are misconfigured.');
        await tx.dailyStreak.upsert({ where: { userDiscordId: input.userId }, create: { userDiscordId: input.userId, lastDay: day, days: streakDays }, update: { lastDay: day, days: streakDays } });
        const existing = await tx.user.findUnique({ where: { discordId: input.userId } });
        const starting = existing ? 0 : await economySetting(tx, 'startingCash');
        if (!economyInteger.safeParse(starting).success) economyError('The starting balance setting is invalid. Ask an administrator to correct it before using this feature.');
        const user = await tx.user.upsert({ where: { discordId: input.userId },
          create: { discordId: input.userId, name: input.name, cash: starting + amount },
          update: { cash: { increment: amount } }, select: { cash: true } });
        await recordEconomyFlow(tx, input.guildId, 'starting_cash', { supply: starting });
        await recordEconomyFlow(tx, input.guildId, 'daily_reward', { supply: amount });
        return { amount, balance: user.cash, requestId: input.eventId, streakDays };
      }, { guildId: input.guildId, actorDiscordId: input.userId });
      return { status: result.requestId === input.eventId ? 'claimed' as const : 'already_claimed' as const,
        amount: result.amount, balance: result.balance, nextClaimAt, streakDays: result.streakDays };
    }),
  claimMessageReward: botProcedure
    .input(z.object({ messageId: discordEventId, userId: z.string().min(1), name: z.string(), guildId: discordEventId.optional() }))
    .mutation(async ({ ctx, input }) => economyOperation(
      ctx.prisma, input.messageId, "message_reward", input.userId, async tx => {
        const { startingCash, minCashPerChat, maxCashPerChat, interval } = await economySettings(
          tx, ["startingCash", "minCashPerChat", "maxCashPerChat", "interval"],
          ["startingCash", "minCashPerChat", "maxCashPerChat"],
        );
        const min = Math.ceil(minCashPerChat);
        const max = Math.floor(maxCashPerChat);
        if (!economyInteger.safeParse(startingCash).success ||
            !economyInteger.safeParse(min).success || !economyInteger.safeParse(max).success || min > max) {
          economyError("Message reward settings are invalid. Ask an administrator to correct them before using this feature.");
        }
        const where = { discordId: input.userId };
        const user = await tx.user.findUnique({ where });
        if (!user) {
          await tx.user.create({ data: { ...where, name: input.name, cash: startingCash } });
          await recordEconomyFlow(tx, input.guildId, "starting_cash", { supply: startingCash });
          return { status: "initialized", amount: startingCash } as const;
        }
        const now = Date.now();
        const lastReward = Number(user.lastMessageRewardAt);
        if (!Number.isFinite(lastReward) || now - lastReward < interval * 1000) {
          return { status: "cooldown", amount: 0 } as const;
        }
        const amount = Math.floor(Math.random() * (max - min + 1)) + min;
        await tx.user.update({
          where,
          data: { cash: { increment: amount }, lastMessageRewardAt: new Date(now) },
        });
        await recordEconomyFlow(tx, input.guildId, "chat_reward", { supply: amount });
        return { status: "awarded", amount } as const;
      },
      { guildId: input.guildId, actorDiscordId: input.userId },
    )),
  transfer: botProcedure
    .input(z.object({
      eventId: discordEventId,
      sourceId: z.string().min(1),
      recipientId: z.string().min(1),
      recipientName: z.string(),
      amount: z.number().int().positive().max(2147483647),
      guildId: discordEventId.optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const { sourceId, recipientId, recipientName, amount } = input;
      if (sourceId === recipientId) economyError("You cannot transfer coins to yourself.");
      const result = await economyOperation(ctx.prisma, input.eventId, "transfer", sourceId, async (tx) => {
        const debit = await tx.user.updateMany({
          where: { discordId: sourceId, cash: { gte: amount } },
          data: { cash: { decrement: amount } },
        });
        if (debit.count !== 1) economyError("You cannot transfer more than your current balance.");
        const existing = await tx.user.findUnique({ where: { discordId: recipientId } });
        const startingCash = existing ? 0 : await economySetting(tx, "startingCash");
        if (!Number.isInteger(startingCash)) economyError("The starting balance setting is invalid. Ask an administrator to correct it before using this feature.");
        const recipient = await tx.user.upsert({
          where: { discordId: recipientId },
          update: { cash: { increment: amount } },
          create: { discordId: recipientId, name: recipientName, cash: startingCash + amount },
        });
        await recordEconomyFlow(tx, input.guildId, "starting_cash", { supply: startingCash });
        return { sourceId, recipientId, amount, guildId: input.guildId ?? null,
          recipient: { discordId: recipient.discordId, name: recipient.name, cash: recipient.cash } };
      }, { guildId: input.guildId, actorDiscordId: sourceId });
      if (result.recipientId !== recipientId || result.amount !== amount || result.guildId !== (input.guildId ?? null)) {
        throw new TRPCError({ code: 'CONFLICT', message: 'This transfer event was already used for different details.' });
      }
      return { recipient: result.recipient };
    }),
  getUserById: botProcedure
    .input(
      z.object({
        id: z.string(),
      })
    )
    .query(async ({ ctx, input }) => {
      const { id } = input;

      const user = await ctx.prisma.user.findUnique({
        where: {
          discordId: id,
        },
        // Bot commands need gameplay state, not dashboard login details.
        select: {
          discordId: true,
          name: true,
          cash: true,
          timeOffset: true,
          failedRobAttempts: true,
          lastMessageRewardAt: true,
          lastRobAt: true,
          lastHeistAt: true,
          lastCoinFlipAt: true,
          lastBodyguardAt: true,
          jailDurationSeconds: true,
        },
      });

      return { user: user && gameplayResponse(user) };
    }),
  create: botProcedure
    .input(
      z.object({
        id: z.string(),
        name: z.string(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, name } = input;
      const user = await ctx.prisma.user.upsert({
        where: {
          discordId: id,
        },
        update: {},
        create: {
          discordId: id,
          name,
        },
      });
      return { user };
    }),
  delete: botProcedure
    .input(
      z.object({
        id: z.string(),
        guildId: discordEventId.optional(),
      })
    )
    .mutation(async ({ ctx, input }) => economyTransaction(ctx.prisma, async tx => {
      const user = await tx.user.delete({ where: { discordId: input.id } });
      await recordEconomyFlow(tx, input.guildId, "wallet_closed", { supply: -user.cash });
      return { user };
    }, { kind: 'wallet_closed', guildId: input.guildId })),
  updateTimeOffset: botProcedure
    .input(
      z.object({
        id: z.string(),
        timeOffset: z.number(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, timeOffset } = input;
      const userTime = await ctx.prisma.user.update({
        where: {
          discordId: id,
        },
        data: { timeOffset: timeOffset },
        select: { timeOffset: true },
      });

      return { userTime };
    }),
  updateLastMessageDate: botProcedure
    .input(
      z.object({
        id: z.string(),
        date: epochMillisText,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, date } = input;

      const lastMessageDate = await ctx.prisma.user.update({
        where: {
          discordId: id,
        },
        data: { lastMessageRewardAt: cooldownDate(date) },
      });

      return { lastMessageDate: gameplayResponse(lastMessageDate) };
    }),
  updateLastRobDate: botProcedure
    .input(
      z.object({
        id: z.string(),
        date: epochMillisText,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, date } = input;

      const lastRobDate = await ctx.prisma.user.update({
        where: {
          discordId: id,
        },
        data: { lastRobAt: cooldownDate(date) },
      });

      return { lastRobDate: gameplayResponse(lastRobDate) };
    }),
  updateLastBodyguardDate: botProcedure
    .input(
      z.object({
        id: z.string(),
        date: epochMillisText,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, date } = input;

      const lastBodyguardDate = await ctx.prisma.user.update({
        where: {
          discordId: id,
        },
        data: { lastBodyguardAt: cooldownDate(date) },
      });

      return { lastBodyguardDate: gameplayResponse(lastBodyguardDate) };
    }),
  updateLastHeistDate: botProcedure
    .input(
      z.object({
        id: z.string(),
        date: epochMillisText,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, date } = input;

      const lastHeistDate = await ctx.prisma.user.update({
        where: {
          discordId: id,
        },
        data: { lastHeistAt: cooldownDate(date) },
      });

      return { lastHeistDate: gameplayResponse(lastHeistDate) };
    }),
  updateLastCoinFlipDate: botProcedure
    .input(
      z.object({
        id: z.string(),
        date: epochMillisText,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, date } = input;

      const lastCoinFlipDate = await ctx.prisma.user.update({
        where: {
          discordId: id,
        },
        data: { lastCoinFlipAt: cooldownDate(date) },
      });

      return { lastCoinFlipDate: gameplayResponse(lastCoinFlipDate) };
    }),
  setJailTime: botProcedure
    .input(
      z.object({
        id: z.string(),
        jailTime: z.string().refine(value => /^-?\d+$/.test(value) && economyInteger.safeParse(Number(value)).success),
        lastHeistDate: epochMillisText.optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, jailTime, lastHeistDate } = input;

      const jt = await ctx.prisma.user.update({
        where: {
          discordId: id,
        },
        data: {
          jailDurationSeconds: Number(jailTime),
          lastHeistAt: lastHeistDate === undefined ? undefined : cooldownDate(lastHeistDate),
        },
      });

      return { jt: gameplayResponse(jt) };
    }),
  setFailedRobAttempts: botProcedure
    .input(
      z.object({
        id: z.string(),
        failedRobAttempts: z.number(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, failedRobAttempts } = input;

      const newValue = await ctx.prisma.user.update({
        where: {
          discordId: id,
        },
        data: { failedRobAttempts: failedRobAttempts },
      });

      return newValue;
    }),
  addCash: botProcedure
    .input(walletAdjustment)
    .mutation(async ({ ctx, input }) => economyTransaction(ctx.prisma, async tx => {
      const userCash = await tx.user.update({
        where: { discordId: input.id },
        data: { cash: { increment: input.cash } },
      });
      await recordEconomyFlow(tx, input.guildId, "wallet_adjustment", { supply: input.cash });
      return { userCash };
    }, { kind: 'wallet_adjustment', guildId: input.guildId })),
  subtractCash: botProcedure
    .input(walletAdjustment.extend({ reason: z.enum(["wallet_adjustment", "starboard_fee"]).default("wallet_adjustment") }))
    .mutation(async ({ ctx, input }) => economyTransaction(ctx.prisma, async tx => {
      const userCash = await tx.user.update({
        where: { discordId: input.id },
        data: { cash: { decrement: input.cash } },
      });
      await recordEconomyFlow(tx, input.guildId, input.reason, { supply: -input.cash });
      return { userCash };
    }, { kind: input.reason, guildId: input.guildId })),
  getGuildLeaderboardPage: botProcedure.input(z.object({ memberIds: boundedArray(z.string().min(1).max(20), 100000),
    userId: z.string(), page: z.number().int().min(0).max(100000).default(0), limit: z.number().int().min(1).max(20).default(20) }))
    // Use POST for this read so a large guild's member list stays out of the URL.
    .mutation(async ({ ctx, input }) => {
      if (!input.memberIds.length) return { entries: [], userRank: null, hasMore: false, totalEntries: 0 };
      const rows = await ctx.prisma.$queryRaw<{ entries: { discordId: string; cash: number; hasFakeId: boolean; rank: number }[]; userRank: number | null; totalEntries: number }[]>`
        WITH ranked AS (
          SELECT u."discordId", u.cash, ROW_NUMBER() OVER (ORDER BY u.cash DESC, u.name DESC, u."discordId" ASC) AS rank,
            EXISTS (SELECT 1 FROM "Item" item JOIN "Inventory" inventory ON inventory."itemId" = item.id
              WHERE item."systemKey" = 'FAKE_ID' AND inventory."userId" = u."discordId") AS "hasFakeId"
          FROM "User" u WHERE u.cash <> 15000
            AND u."discordId" IN (SELECT jsonb_array_elements_text(${JSON.stringify(input.memberIds)}::jsonb))
        ), page AS (SELECT * FROM ranked ORDER BY rank OFFSET ${input.page * input.limit} LIMIT ${input.limit + 1})
        SELECT COALESCE((SELECT jsonb_agg(jsonb_build_object('discordId', "discordId", 'cash', cash,
          'hasFakeId', "hasFakeId", 'rank', rank::int) ORDER BY rank) FROM page), '[]'::jsonb) AS entries,
          (SELECT rank::int FROM ranked WHERE "discordId" = ${input.userId} AND NOT "hasFakeId") AS "userRank",
          (SELECT COUNT(*)::int FROM ranked) AS "totalEntries"
      `;
      const result = rows[0]!;
      return { entries: result.entries.slice(0, input.limit), userRank: result.userRank, hasMore: result.entries.length > input.limit, totalEntries: result.totalEntries };
    }),
  getGuildLeaderboard: botProcedure
    .input(z.object({ memberIds: boundedArray(z.string().min(1).max(20), 100000) }))
    .mutation(async ({ ctx, input }) => {
      if (input.memberIds.length === 0) return { leaderboard: [] };
      // Send membership as one parameter so large guilds don't hit PostgreSQL's
      // parameter limit. Rank remains relative to the entire guild.
      const leaderboard = await ctx.prisma.$queryRaw<{
        discordId: string;
        cash: number;
        hasFakeId: boolean;
      }[]>`
        SELECT u."discordId", u.cash, EXISTS (
          SELECT 1 FROM "Item" item JOIN "Inventory" inventory ON inventory."itemId" = item.id
          WHERE item."systemKey" = 'FAKE_ID' AND inventory."userId" = u."discordId"
        ) AS "hasFakeId"
        FROM "User" u
        WHERE u.cash <> 15000
          AND u."discordId" IN (SELECT jsonb_array_elements_text(${JSON.stringify(input.memberIds)}::jsonb))
        ORDER BY u.cash DESC, u.name DESC, u."discordId" ASC
      `;
      return { leaderboard };
    }),
  // Keep the original endpoint for callers predating guild membership input.
  getLeaderboard: botProcedure.query(async ({ ctx }) => {
    const fakeId = await ctx.prisma.item.findUnique({ where: { systemKey: "FAKE_ID" }, select: { id: true } });
    const leaderboard = await ctx.prisma.user.findMany({
      where: {
        NOT: { cash: 15000 }
      },
      orderBy: [
        {
          cash: "desc",
        },
        {
          name: "desc",
        },
        { discordId: "asc" },
      ],
      select: {
        discordId: true,
        cash: true,
        items: fakeId ? {
          where: { itemId: fakeId.id },
          select: { itemId: true },
        } : false,
      },
    });

    return { leaderboard: leaderboard.map((user) => ({
      discordId: user.discordId,
      cash: user.cash,
      hasFakeId: !!user.items?.length,
    })) };
  }),
});
