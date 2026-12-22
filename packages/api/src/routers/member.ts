import { z } from "zod";
import { t } from "../trpc";
import { requireCommunityMember } from "../memberAccess";
import { dailyRewardWindow } from "../economy";
import { TRPCError } from '@trpc/server';
import type { APIGuildMember, APIRole } from 'discord-api-types/v10';
import { discordRequest } from '../discord';
import { userRouter } from './user';
import { itemRouter } from './item';
import { colors, colorVouchers } from '@bbc-bot/node/colorRoles.cjs';

async function player(ctx: Parameters<typeof requireCommunityMember>[0]) {
  const identity = await requireCommunityMember(ctx);
  const [member, jail, sentence] = await Promise.all([
    discordRequest<APIGuildMember>(`https://discord.com/api/v10/guilds/${identity.guildId}/members/${identity.userId}`,
      { headers: { Authorization: `Bot ${process.env.DISCORD_TOKEN}` } }, 'Checking member roles'),
    ctx.prisma.setting.findUnique({ where: { settingKey: 'roleIdInmate' } }),
    ctx.prisma.user.findUnique({ where: { discordId: identity.userId }, select: { lastHeistAt: true, jailDurationSeconds: true } }),
  ]);
  if (!jail?.settingValue) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'The jail role must be configured before using the shop or daily claim.' });
  const jailedUntil = Number(sentence?.lastHeistAt) + (sentence?.jailDurationSeconds ?? 0) * 1000;
  if (member.roles.includes(jail.settingValue) || jailedUntil > Date.now())
    throw new TRPCError({ code: 'FORBIDDEN', message: 'This action is unavailable while serving jail time.' });
  return { ...identity, member };
}

export const memberRouter = t.router({
  claimDaily: t.procedure.input(z.object({ requestId: z.string().uuid() })).mutation(async ({ ctx, input }) => {
    const { userId, guildId } = await player(ctx);
    return userRouter.createCaller({ ...ctx, botAuthenticated: true }).claimDaily({ eventId: input.requestId,
      userId, guildId, name: (ctx.session!.user?.name || 'Member').slice(0, 100) });
  }),
  shop: t.procedure.input(z.object({ cursor: z.number().int().positive().optional() })).query(async ({ ctx, input }) => {
    const { userId } = await requireCommunityMember(ctx);
    const [user, rows] = await Promise.all([
      ctx.prisma.user.findUnique({ where: { discordId: userId }, select: { cash: true } }),
      ctx.prisma.item.findMany({ where: input.cursor ? { id: { gt: input.cursor } } : {}, orderBy: { id: 'asc' }, take: 26 }),
    ]);
    return { balance: user?.cash ?? 0, items: rows.slice(0, 25).map(item => ({ ...item,
      price: item.percentage ? Math.round((user?.cash ?? 0) * item.buyPrice / 100) : item.buyPrice })),
      nextCursor: rows.length > 25 ? rows[24]!.id : undefined };
  }),
  buy: t.procedure.input(z.object({ requestId: z.string().uuid(), itemId: z.number().int().positive(),
    expectedPrice: z.number().int().min(0).max(2147483647) })).mutation(async ({ ctx, input }) => {
    const { userId, guildId, member } = await player(ctx);
    const previous = await ctx.prisma.economyOperation.findUnique({ where: { kind_eventId: { kind: 'web_purchase', eventId: input.requestId } } });
    if (previous) {
      if (previous.userDiscordId !== userId) throw new TRPCError({ code: "CONFLICT", message: "This request conflicts with an existing operation. Refresh to check its status before submitting again." });
      return itemRouter.createCaller({ ...ctx, botAuthenticated: true }).purchase({ ...input, userId, guildId, roleGiven: null });
    }
    const internal = process.env.API_INTERNAL_URL && new URL(process.env.API_INTERNAL_URL).hostname === 'dashboard';
    let state: { ready?: boolean; holdupVictimId?: string };
    try {
      const response = await globalThis.fetch(internal ? 'http://bot:3002/health' : 'http://127.0.0.1:3002/health', {
        headers: { Authorization: `Bearer ${process.env.BOT_API_SECRET}` }, signal: AbortSignal.timeout(3000), redirect: 'error',
      });
      if (!response.ok) throw Error('Bot unavailable');
      state = z.object({ ready: z.boolean(), holdupVictimId: z.string().optional() }).parse(await response.json());
    } catch { throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Botlog must be online to verify purchase eligibility. Wait for it to reconnect before buying.' }); }
    if (!state.ready) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Botlog is still starting. Try buying again shortly.' });
    if (state.holdupVictimId === userId) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'You cannot buy an item while you are the target of an active holdup. Wait for it to finish.' });
    const item = await ctx.prisma.item.findUnique({ where: { id: input.itemId } });
    if (!item) throw new TRPCError({ code: "NOT_FOUND", message: "This shop item no longer exists or is not available here. Refresh the list." });
    if (item.roleGiven && !['BODYGUARD', 'REFRESHER_ORB'].includes(item.systemKey ?? '')) {
      const roles = await discordRequest<APIRole[]>(`https://discord.com/api/v10/guilds/${guildId}/roles`,
        { headers: { Authorization: `Bot ${process.env.DISCORD_TOKEN}` } }, 'Checking shop role');
      if (!roles.some(role => role.id === item.roleGiven)) throw new TRPCError({ code: 'BAD_REQUEST', message: 'The shop role no longer exists.' });
      const voucherWithAccessRole = Object.hasOwn(colorVouchers, item.name) && !colors.some(color => color.value === item.roleGiven);
      if (member.roles.includes(item.roleGiven) && !voucherWithAccessRole) throw new TRPCError({ code: 'BAD_REQUEST', message: 'You already have this role.' });
    }
    return itemRouter.createCaller({ ...ctx, botAuthenticated: true }).purchase({ ...input, userId, guildId, roleGiven: item.roleGiven });
  }),
  overview: t.procedure.query(async ({ ctx }) => {
    const { userId, guildId } = await requireCommunityMember(ctx);
    const [user, settings, streak, today] = await Promise.all([
      ctx.prisma.user.findUnique({
        where: { discordId: userId },
        select: {
          cash: true,
          lastRobAt: true,
          lastHeistAt: true,
          lastCoinFlipAt: true,
          lastBodyguardAt: true,
          jailDurationSeconds: true,
        },
      }),
      ctx.prisma.setting.findMany({
        where: {
          settingKey: {
            in: [
              "dailyReward",
              "robCooldown",
              "heistCooldown",
              "coinflipCooldown",
              "bodyguardDuration",
            ],
          },
        },
        select: { settingKey: true, settingValue: true },
      }),
      ctx.prisma.dailyStreak.findUnique({ where: { userDiscordId: userId } }),
      ctx.prisma.economyOperation.findUnique({
        where: {
          kind_eventId: {
            kind: "daily_reward",
            eventId: userId + ":" + dailyRewardWindow().day,
          },
        },
        select: { eventId: true },
      }),
    ]);
    const config = Object.fromEntries(
      settings.map((row) => [row.settingKey, Number(row.settingValue)])
    );
    const cooldowns = [
      ["Robbery", user?.lastRobAt, config.robCooldown],
      ["Heist", user?.lastHeistAt, config.heistCooldown],
      ["Coinflip", user?.lastCoinFlipAt, config.coinflipCooldown],
      ["Bodyguard protection", user?.lastBodyguardAt, config.bodyguardDuration],
    ].map(([name, date, duration]) => ({
      name: String(name),
      availableAt:
        date instanceof Date &&
        typeof duration === "number" &&
        Number.isFinite(duration)
          ? new Date(date.getTime() + duration * 1000)
          : null,
    }));
    return {
      userId,
      guildId,
      balance: user?.cash ?? null,
      cooldowns,
      dailyReward: config.dailyReward ?? 0,
      claimedToday: Boolean(today),
      nextDailyAt: dailyRewardWindow().nextClaimAt,
      streakDays: streak?.days ?? 0,
      asOf: new Date(),
    };
  }),
  inventory: t.procedure
    .input(z.object({ cursor: z.number().int().positive().optional() }))
    .query(async ({ ctx, input }) => {
      const { userId } = await requireCommunityMember(ctx);
      const rows = await ctx.prisma.inventory.findMany({
        where: {
          userDiscordId: userId,
          amount: { gt: 0 },
          ...(input.cursor ? { itemId: { gt: input.cursor } } : {}),
        },
        select: {
          itemId: true,
          amount: true,
          item: { select: { name: true, emoji: true, description: true } },
        },
        orderBy: { itemId: "asc" },
        take: 26,
      });
      return {
        items: rows.slice(0, 25),
        nextCursor: rows.length > 25 ? rows[24]!.itemId : undefined,
      };
    }),
  history: t.procedure
    .input(z.object({ cursor: z.string().regex(/^\d+$/).optional() }))
    .query(async ({ ctx, input }) => {
      const { userId } = await requireCommunityMember(ctx);
      const rows = await ctx.prisma.walletEntry.findMany({
        where: {
          userDiscordId: userId,
          ...(input.cursor ? { id: { lt: BigInt(input.cursor) } } : {}),
        },
        orderBy: { id: "desc" },
        take: 26,
      });
      return {
        entries: rows.slice(0, 25),
        nextCursor: rows.length > 25 ? rows[24]!.id.toString() : undefined,
      };
    }),
});
