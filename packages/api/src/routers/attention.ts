import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import { t } from '../trpc';
import { requireEconomyManager } from '../guildAccess';
import { discordEventId, economyTransaction } from '../economy';
import { recordDashboardActivity } from '../dashboardActivity';
import { timestampCursor, timestampBoundary, encodeTimestampCursor } from '../pagination';

const source = z.enum(['schedules','giveaways','roles','colors']);
export const attentionRouter = t.router({
  close: t.procedure.input(z.object({ guildId: discordEventId, source: z.enum(['schedules','giveaways','roles']), id: z.string(),
    note: z.string().trim().min(5).max(500) })).mutation(async ({ ctx, input }) => {
    await requireEconomyManager(ctx, input.guildId);
    return economyTransaction(ctx.prisma, async tx => {
      const changed = input.source === 'schedules'
        ? await tx.scheduledDelivery.updateMany({ where: { id: input.id, status: { in: ['FAILED','UNCERTAIN'] },
            schedule: { guildId: input.guildId, kind: 'ANNOUNCEMENT' } }, data: { status: 'RESOLVED', error: 'Reviewed: ' + input.note } })
        : input.source === 'giveaways'
        ? await tx.giveawayRequest.updateMany({ where: { id: input.id, guildId: input.guildId, status: 'FAILED' }, data: { status: 'RESOLVED', error: 'Reviewed: ' + input.note } })
        : await tx.recoveryAction.updateMany({ where: { id: input.id, guildId: input.guildId, status: { in: ['FAILED','UNCERTAIN'] } }, data: { status: 'RESOLVED', note: input.note } });
      if (!changed.count) throw new TRPCError({ code: 'CONFLICT', message: 'This record is not available for manual resolution. An attempt may still be running.' });
      await recordDashboardActivity(tx, ctx.session, input.guildId, { kind: 'RECOVERY_CHANGE', before: { source: input.source, id: input.id },
        after: { resolved: true, note: input.note } });
      return { resolved: true };
    });
  }),
  list: t.procedure.input(z.object({ guildId: discordEventId, source, cursor: timestampCursor.optional() })).query(async ({ ctx, input }) => {
    await requireEconomyManager(ctx, input.guildId);
    const page = { take: 26 };
    const after = input.cursor ? { AND: [timestampBoundary(input.cursor, 'updatedAt')] } : {};
    let nextCursor: string | undefined;
    let items: { id: string; title: string; status: string; detail: string | null; at: Date | null; retry: boolean; url: string | null }[];
    if (input.source === 'schedules') {
      const rows = await ctx.prisma.scheduledDelivery.findMany({ where: { ...after, schedule: { guildId: input.guildId, kind: 'ANNOUNCEMENT' },
        OR: [{ status: { in: ['FAILED','UNCERTAIN'] } }, { status: 'SENDING', updatedAt: { lt: new Date(Date.now() - 120000) } }] },
        ...page, orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], include: { schedule: true } });
      if (rows.length > 25) nextCursor = encodeTimestampCursor(rows[24]!, rows[24]!.updatedAt);
      items = rows.map(row => ({ id: row.id, title: row.schedule.title, status: row.status, detail: row.error, at: row.updatedAt, retry: false,
        url: row.messageId && row.schedule.channelId ? `https://discord.com/channels/${input.guildId}/${row.schedule.channelId}/${row.messageId}` : null }));
    } else if (input.source === 'giveaways') {
      const rows = await ctx.prisma.giveawayRequest.findMany({ where: { ...after, guildId: input.guildId,
        status: { notIn: ['DONE','RESOLVED'] }, OR: [{ error: { not: null } }, { status: 'FAILED' }] }, ...page, orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }] });
      if (rows.length > 25) nextCursor = encodeTimestampCursor(rows[24]!, rows[24]!.updatedAt);
      items = rows.map(row => ({ id: row.id, title: row.action + ' giveaway', status: row.status, detail: row.error, at: row.updatedAt, retry: false, url: null }));
    } else if (input.source === 'roles') {
      const rows = await ctx.prisma.recoveryAction.findMany({ where: { ...after, guildId: input.guildId, status: { notIn: ['DONE','RESOLVED','REFUNDED'] } },
        ...page, orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }] });
      if (rows.length > 25) nextCursor = encodeTimestampCursor(rows[24]!, rows[24]!.updatedAt);
      items = rows.map(row => ({ id: row.id, title: row.kind + ' · ' + row.userDiscordId, status: row.status, detail: row.note, at: row.updatedAt,
        retry: ['ROLE_DELIVERY','BAIL_ROLE','JAIL_ROLE'].includes(row.kind) && ['FAILED','UNCERTAIN'].includes(row.status),
        url: row.messageId && row.channelId ? `https://discord.com/channels/${input.guildId}/${row.channelId}/${row.messageId}` : null }));
    } else {
      const rows = await ctx.prisma.colorRoleClaim.findMany({ where: { guildId: input.guildId,
        ...(input.cursor ? { id: { lt: input.cursor.id } } : {}),
        OR: [{ delivered: false }, { expiresAt: { lte: new Date() } }] }, ...page, orderBy: { id: 'desc' } });
      if (rows.length > 25) nextCursor = encodeTimestampCursor(rows[24]!, rows[24]!.expiresAt);
      items = rows.map(row => ({ id: row.id, title: 'Color role · ' + row.userDiscordId, status: row.delivered ? 'EXPIRY_PENDING' : 'DELIVERY_PENDING',
        detail: 'The color-role worker retries delivery and expiry. Check member roles and bot permissions.', at: row.expiresAt, retry: false, url: null }));
    }
    return { items: items.slice(0, 25), nextCursor };
  }),
  review: t.procedure.input(z.object({ guildId: discordEventId, source, id: z.string(), note: z.string().trim().min(5).max(500) }))
    .mutation(async ({ ctx, input }) => {
      await requireEconomyManager(ctx, input.guildId);
      return economyTransaction(ctx.prisma, async tx => {
        const exists = input.source === 'schedules'
          ? await tx.scheduledDelivery.findFirst({ where: { id: input.id, schedule: { guildId: input.guildId, kind: 'ANNOUNCEMENT' } } })
          : input.source === 'giveaways' ? await tx.giveawayRequest.findFirst({ where: { id: input.id, guildId: input.guildId } })
          : input.source === 'roles' ? await tx.recoveryAction.findFirst({ where: { id: input.id, guildId: input.guildId } })
          : await tx.colorRoleClaim.findFirst({ where: { id: input.id, guildId: input.guildId } });
        if (!exists) throw new TRPCError({ code: "NOT_FOUND", message: "This record no longer exists or is not available here. Refresh the list." });
        await recordDashboardActivity(tx, ctx.session, input.guildId, { kind: 'RECOVERY_CHANGE',
          before: { source: input.source, id: input.id }, after: { reviewed: true, note: input.note } });
        return { reviewed: true, note: 'Review saved in activity. No messages were resent, roles changed, or coins moved. Automatic reconciliation may continue.' };
      });
    }),
});
