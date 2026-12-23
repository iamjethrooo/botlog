import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import { t, botProcedure } from '../trpc';
import { requireEconomyManager } from '../guildAccess';
import { fetchGuildChannels } from '../guildFeatureHealth';
import { discordEventId, economyTransaction } from '../economy';
import { recordDashboardActivity } from '../dashboardActivity';

const channels = z.array(discordEventId).max(100).refine(ids => new Set(ids).size === ids.length);
const rules = z.object({ guildId: discordEventId, restrictCommands: z.boolean(), commandChannelIds: channels,
  rewardExcludedChannelIds: channels, mediaOnlyChannelIds: channels, mediaDiscussionChannelId: discordEventId.nullable() });
const defaults = (guildId: string) => ({ guildId, restrictCommands: false, commandChannelIds: [],
  rewardExcludedChannelIds: [], mediaOnlyChannelIds: [], mediaDiscussionChannelId: null });

export const rulesRouter = t.router({
  forBot: botProcedure.input(z.object({ guildId: discordEventId })).query(async ({ ctx, input }) =>
    await ctx.prisma.serverRules.findUnique({ where: { guildId: input.guildId } }) ?? defaults(input.guildId)),
  get: t.procedure.input(z.object({ guildId: discordEventId })).query(async ({ ctx, input }) => {
    await requireEconomyManager(ctx, input.guildId);
    return await ctx.prisma.serverRules.findUnique({ where: { guildId: input.guildId } }) ?? defaults(input.guildId);
  }),
  save: t.procedure.input(rules).mutation(async ({ ctx, input }) => {
    await requireEconomyManager(ctx, input.guildId);
    const available = await fetchGuildChannels(input.guildId);
    const selected = [...input.commandChannelIds, ...input.rewardExcludedChannelIds, ...input.mediaOnlyChannelIds,
      ...(input.mediaDiscussionChannelId ? [input.mediaDiscussionChannelId] : [])];
    if (selected.some(id => !available.some(channel => channel.id === id && [0, 5].includes(channel.type))))
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'Choose existing text channels in this server.' });
    if ((input.restrictCommands && !input.commandChannelIds.length) ||
        (input.mediaOnlyChannelIds.length && !input.mediaDiscussionChannelId) ||
        (input.mediaDiscussionChannelId && input.mediaOnlyChannelIds.includes(input.mediaDiscussionChannelId)))
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'Choose allowed command channels and a separate media discussion channel.' });
    return economyTransaction(ctx.prisma, async tx => {
      const before = await tx.serverRules.findUnique({ where: { guildId: input.guildId } });
      const saved = await tx.serverRules.upsert({ where: { guildId: input.guildId }, create: input, update: input });
      await recordDashboardActivity(tx, ctx.session, input.guildId, { kind: 'OPERATOR_SETTINGS', before: before ?? {}, after: { ...saved } });
      return saved;
    });
  }),
});
