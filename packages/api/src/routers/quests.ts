import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import { t } from '../trpc';
import { requireEconomyManager } from '../guildAccess';
import { requireCommunityMember } from '../memberAccess';
import { discordEventId, economyInteger, economyTransaction, recordEconomyFlow } from '../economy';
import { recordDashboardActivity } from '../dashboardActivity';
import { questProgress, questProgressBatch } from '../questProgress';

export const questsRouter = t.router({
  list: t.procedure.input(z.object({ guildId: discordEventId.optional(), cursor: z.string().optional(), history: z.boolean().default(false) }))
    .query(async ({ ctx, input }) => {
      const member = input.guildId ? null : await requireCommunityMember(ctx);
      const guildId = input.guildId ?? member!.guildId;
      if (input.guildId) await requireEconomyManager(ctx, guildId);
      const quests = await ctx.prisma.quest.findMany({ where: { guildId,
        ...(input.history ? { OR: [{ enabled: false }, { endsAt: { lte: new Date() } }] }
          : { enabled: true, OR: [{ endsAt: null }, { endsAt: { gt: new Date() } }] }),
        ...(input.cursor ? { id: { lt: input.cursor } } : {}) }, orderBy: { id: 'desc' }, take: 26,
        include: { _count: { select: { claims: true } } } });
      const page = quests.slice(0, 25);
      const [progress, claims] = member && page.length ? await Promise.all([
        questProgressBatch(ctx.prisma, page, member.userId),
        ctx.prisma.questClaim.findMany({ where: { questId: { in: page.map(quest => quest.id) }, userDiscordId: member.userId } }),
      ]) : [new Map<string, number>(), []];
      const claimsByQuest = new Map(claims.map(claim => [claim.questId, claim]));
      return { quests: page.map(quest => ({ ...quest,
        progress: member ? progress.get(quest.id) ?? 0 : null,
        claim: member ? claimsByQuest.get(quest.id) ?? null : null })),
        nextCursor: quests.length > 25 ? quests[24]!.id : undefined };
    }),
  create: t.procedure.input(z.object({ guildId: discordEventId, requestId: z.string().uuid(), title: z.string().trim().min(1).max(100),
    description: z.string().max(1000), metric: z.enum(['DAILY_CLAIMS','CHAT_REWARDS','CONTRIBUTIONS','EVENT_ATTENDANCE']),
    target: economyInteger.positive(), reward: economyInteger.nonnegative().default(0), maxClaims: z.number().int().min(1).max(10000).default(100),
    endsAt: z.date().nullable() })).mutation(async ({ ctx, input }) => {
      await requireEconomyManager(ctx, input.guildId);
      return economyTransaction(ctx.prisma, async tx => {
        const { requestId, ...data } = input;
        const previous = await tx.quest.findUnique({ where: { id: requestId } });
        if (previous) {
          if (Object.entries(data).some(([key, value]) => key === 'endsAt'
            ? previous.endsAt?.getTime() !== (value as Date | null)?.getTime()
            : previous[key as keyof typeof previous] !== value)) throw new TRPCError({ code: 'CONFLICT', message: 'Retry the original quest details.' });
          return previous;
        }
        if (input.reward * input.maxClaims > 2147483647 || (input.endsAt && (input.endsAt.getTime() <= Date.now() || input.endsAt.getUTCFullYear() >= 9999)))
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Choose a future deadline and a reward budget within 2,147,483,647 coins.' });
        if (await tx.quest.count({ where: { guildId: input.guildId, enabled: true, OR: [{ endsAt: null }, { endsAt: { gt: new Date() } }] } }) >= 20)
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Keep at most 20 active quests.' });
        const quest = await tx.quest.create({ data: { id: requestId, ...data } });
        await recordDashboardActivity(tx, ctx.session, input.guildId, { kind: 'COMMUNITY_CHANGE', before: {},
          after: { action: 'quest_created', id: quest.id, title: quest.title, reward: quest.reward, maxClaims: quest.maxClaims } });
        return quest;
      });
    }),
  setEnabled: t.procedure.input(z.object({ guildId: discordEventId, id: z.string(), enabled: z.boolean() })).mutation(async ({ ctx, input }) => {
    await requireEconomyManager(ctx, input.guildId);
    return economyTransaction(ctx.prisma, async tx => {
      const previous = await tx.quest.findFirst({ where: { id: input.id, guildId: input.guildId } });
      if (!previous) throw new TRPCError({ code: "NOT_FOUND", message: "This quest no longer exists or is not available here. Refresh the list." });
      if (input.enabled && !previous.enabled) {
        if (previous.endsAt && previous.endsAt.getTime() <= Date.now())
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'An expired quest cannot be resumed.' });
        if (await tx.quest.count({ where: { guildId: input.guildId, enabled: true, OR: [{ endsAt: null }, { endsAt: { gt: new Date() } }] } }) >= 20)
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Keep at most 20 active quests.' });
      }
      const changed = await tx.quest.updateMany({ where: { id: input.id, guildId: input.guildId }, data: { enabled: input.enabled } });
      if (!changed.count) throw new TRPCError({ code: "NOT_FOUND", message: "This quest no longer exists or is not available here. Refresh the list." });
      await recordDashboardActivity(tx, ctx.session, input.guildId, { kind: 'COMMUNITY_CHANGE', before: { id: input.id }, after: { enabled: input.enabled } });
      return { saved: true };
    });
  }),
  claim: t.procedure.input(z.object({ id: z.string() })).mutation(async ({ ctx, input }) => {
    const { userId, guildId } = await requireCommunityMember(ctx);
    return economyTransaction(ctx.prisma, async tx => {
      const key = { questId_userDiscordId: { questId: input.id, userDiscordId: userId } };
      const quest = await tx.quest.findFirst({ where: { id: input.id, guildId } });
      if (!quest) throw new TRPCError({ code: "NOT_FOUND", message: "This quest no longer exists or is not available here. Refresh the list." });
      const previous = await tx.questClaim.findUnique({ where: key });
      if (previous) return previous;
      if (!quest.enabled || (quest.endsAt && quest.endsAt.getTime() <= Date.now()) ||
          await questProgress(tx, quest, userId) < quest.target)
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'This quest is not eligible for a reward claim. Check its current status, deadline, and your progress.' });
      if (await tx.questClaim.count({ where: { questId: quest.id } }) >= quest.maxClaims)
        throw new TRPCError({ code: 'CONFLICT', message: 'All rewards for this quest have been claimed.' });
      const claim = await tx.questClaim.create({ data: { questId: quest.id, userDiscordId: userId, title: quest.title, reward: quest.reward } });
      if (quest.reward) {
        await tx.user.update({ where: { discordId: userId }, data: { cash: { increment: quest.reward } } });
        await recordEconomyFlow(tx, guildId, 'quest_reward', { supply: quest.reward });
      }
      return claim;
    }, { kind: 'quest_reward', guildId, eventId: input.id + ':' + userId, actorDiscordId: userId });
  }),
  achievements: t.procedure.input(z.object({ cursor: z.string().optional() })).query(async ({ ctx, input }) => {
    const { userId } = await requireCommunityMember(ctx);
    const claims = await ctx.prisma.questClaim.findMany({ where: { userDiscordId: userId,
      ...(input.cursor ? { questId: { lt: input.cursor } } : {}) }, orderBy: { questId: 'desc' }, take: 26 });
    return { claims: claims.slice(0, 25), nextCursor: claims.length > 25 ? claims[24]!.questId : undefined };
  }),
});
