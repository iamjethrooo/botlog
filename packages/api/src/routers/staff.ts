import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import type { APIRole } from 'discord-api-types/v10';
import { t } from '../trpc';
import { requireEconomyManager, staffCapabilities } from '../guildAccess';
import { sessionUser } from '../memberAccess';
import { discordRequest } from '../discord';
import { discordEventId, economyTransaction } from '../economy';
import { recordDashboardActivity } from '../dashboardActivity';
import { fetchGuildChannels } from '../guildFeatureHealth';

export const staffRouter = t.router({
  channels: t.procedure.input(z.object({ guildId: discordEventId })).query(async ({ ctx, input }) => {
    let allowed = false;
    for (const capability of staffCapabilities) {
      try { await requireEconomyManager(ctx, input.guildId, capability); allowed = true; break; }
      catch (error) { if (!(error instanceof TRPCError) || error.code !== 'FORBIDDEN') throw error; }
    }
    if (!allowed) throw new TRPCError({ code: 'FORBIDDEN' });
    return { channels: (await fetchGuildChannels(input.guildId)).filter(channel => [0, 5].includes(channel.type)) };
  }),
  available: t.procedure.query(async ({ ctx }) => {
    sessionUser(ctx);
    const guildId = process.env.GUILD_ID;
    if (!guildId) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR' });
    const capabilities: string[] = [];
    for (const capability of staffCapabilities) {
      try { await requireEconomyManager(ctx, guildId, capability); capabilities.push(capability); }
      catch (error) { if (!(error instanceof TRPCError) || error.code !== 'FORBIDDEN') throw error; }
    }
    return { guildId, capabilities };
  }),
  grants: t.procedure.input(z.object({ guildId: discordEventId })).query(async ({ ctx, input }) => {
    await requireEconomyManager(ctx, input.guildId);
    return ctx.prisma.staffGrant.findMany({ where: { guildId: input.guildId }, orderBy: [{ roleId: 'asc' }, { capability: 'asc' }] });
  }),
  save: t.procedure.input(z.object({ guildId: discordEventId, roleId: discordEventId,
    capabilities: z.array(z.enum(staffCapabilities)).max(4).refine(values => new Set(values).size === values.length) }))
    .mutation(async ({ ctx, input }) => {
      await requireEconomyManager(ctx, input.guildId);
      if (input.capabilities.length) {
        const roles = await discordRequest<APIRole[]>(`https://discord.com/api/v10/guilds/${input.guildId}/roles`,
          { headers: { Authorization: `Bot ${process.env.DISCORD_TOKEN}` } }, 'Checking staff role');
        if (!roles.some(role => role.id === input.roleId && !role.managed && role.id !== input.guildId))
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Choose an existing member role, not @everyone or an integration role.' });
      }
      return economyTransaction(ctx.prisma, async tx => {
        const before = await tx.staffGrant.findMany({ where: { guildId: input.guildId, roleId: input.roleId } });
        await tx.staffGrant.deleteMany({ where: { guildId: input.guildId, roleId: input.roleId } });
        if (input.capabilities.length) await tx.staffGrant.createMany({ data: input.capabilities.map(capability => ({ guildId: input.guildId, roleId: input.roleId, capability })) });
        await recordDashboardActivity(tx, ctx.session, input.guildId, { kind: 'OPERATOR_SETTINGS',
          before: { roleId: input.roleId, capabilities: before.map(grant => grant.capability) },
          after: { roleId: input.roleId, capabilities: input.capabilities } });
        return { saved: true };
      });
    }),
});
