import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import { t } from '../trpc';
import { requireEconomyManager } from '../guildAccess';
import { requireCommunityMember, sessionUser } from '../memberAccess';
import { discordEventId, economyTransaction } from '../economy';
import { recordDashboardActivity } from '../dashboardActivity';
import { fetchGuildChannels } from '../guildFeatureHealth';
import type { CommunityEvent } from '@prisma/client';
import { timestampCursor, timestampBoundary, encodeTimestampCursor } from '../pagination';

type EventDraft = { guildId: string; title: string; description: string; startsAt: Date; capacity: number; channelId: string | null; reminderMinutes: number };
function verifyEventReplay(previous: CommunityEvent, input: EventDraft) {
  if (previous.guildId !== input.guildId || previous.title !== input.title || previous.description !== input.description ||
      previous.startsAt.getTime() !== input.startsAt.getTime() || previous.capacity !== input.capacity ||
      previous.reminderChannelId !== input.channelId || previous.reminderMinutes !== input.reminderMinutes)
    throw new TRPCError({ code: 'CONFLICT', message: 'Retry the original event details.' });
  return previous;
}

export const eventsRouter = t.router({
  list: t.procedure.input(z.object({ guildId: discordEventId.optional(), cursor: timestampCursor.optional(),
    history: z.boolean().default(false) })).query(async ({ ctx, input }) => {
    const user = sessionUser(ctx);
    const guildId = input.guildId ?? (await requireCommunityMember(ctx)).guildId;
    if (input.guildId) await requireEconomyManager(ctx, guildId, 'EVENTS');
    const events = await ctx.prisma.communityEvent.findMany({ where: { guildId,
      ...(input.history ? { OR: [{ cancelled: true }, { startsAt: { lte: new Date() } }] }
        : { cancelled: false, startsAt: { gt: new Date() } }),
      ...(input.cursor ? { AND: [timestampBoundary(input.cursor, 'startsAt', !input.history, true)] } : {}) },
      orderBy: [{ startsAt: input.history ? 'desc' : 'asc' }, { id: 'asc' }],
      take: 26,
      include: { rsvps: { where: { userDiscordId: user.discordId }, take: 1 } } });
    const counts = await ctx.prisma.eventRsvp.groupBy({ by: ['eventId'],
      where: { eventId: { in: events.map(event => event.id) }, response: 'GOING' }, _count: { _all: true } });
    return { events: events.slice(0, 25).map(event => ({ ...event, going: counts.find(row => row.eventId === event.id)?._count._all ?? 0 })),
      nextCursor: events.length > 25 ? encodeTimestampCursor(events[24]!, events[24]!.startsAt) : undefined };
  }),
  create: t.procedure.input(z.object({ guildId: discordEventId, requestId: z.string().uuid(),
    title: z.string().trim().min(1).max(100), description: z.string().trim().max(1000),
    startsAt: z.date(), capacity: z.number().int().min(0).max(100000),
    channelId: discordEventId.nullable(), reminderMinutes: z.number().int().min(1).max(10080).default(60) }))
    .mutation(async ({ ctx, input }) => {
      await requireEconomyManager(ctx, input.guildId, 'EVENTS');
      const previous = await ctx.prisma.communityEvent.findUnique({ where: { id: input.requestId } });
      if (previous) return verifyEventReplay(previous, input);
      if (input.startsAt.getTime() <= Date.now() + 60000 || input.startsAt.getUTCFullYear() >= 9999)
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Choose a start time at least one minute in the future.' });
      if (input.channelId && !(await fetchGuildChannels(input.guildId)).some(channel => channel.id === input.channelId && [0, 5].includes(channel.type)))
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Choose a text channel in this server.' });
      return economyTransaction(ctx.prisma, async tx => {
        // A concurrent request may have committed since the initial read.
        const saved = await tx.communityEvent.findUnique({ where: { id: input.requestId } });
        if (saved) return verifyEventReplay(saved, input);
        if (await tx.communityEvent.count({ where: { guildId: input.guildId, cancelled: false, startsAt: { gt: new Date() } } }) >= 100)
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Keep at most 100 upcoming events.' });
        const announcementId = input.channelId ? `event:${input.requestId}` : null;
        if (announcementId && await tx.scheduledPost.count({ where: { guildId: input.guildId, kind: 'ANNOUNCEMENT', enabled: true } }) >= 100)
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Keep at most 100 active announcements, including event reminders.' });
        const event = await tx.communityEvent.create({ data: { id: input.requestId, guildId: input.guildId,
          title: input.title, description: input.description, startsAt: input.startsAt, capacity: input.capacity, announcementId,
          reminderChannelId: input.channelId, reminderMinutes: input.reminderMinutes } });
        if (announcementId && input.channelId) await tx.scheduledPost.create({ data: { id: announcementId,
          ownerDiscordId: sessionUser(ctx).discordId, guildId: input.guildId, channelId: input.channelId, kind: 'ANNOUNCEMENT',
          title: 'Event reminder: ' + input.title, content: input.description + '\nStarts <t:' + Math.floor(input.startsAt.getTime() / 1000) + ':F>. RSVP in the community dashboard.',
          nextAt: new Date(Math.max(Date.now() + 1000, input.startsAt.getTime() - input.reminderMinutes * 60000)) } });
        await recordDashboardActivity(tx, ctx.session, input.guildId, { kind: 'COMMUNITY_CHANGE', before: {},
          after: { action: 'event_created', eventId: event.id, title: event.title, startsAt: event.startsAt.toISOString(), capacity: event.capacity } });
        return event;
      });
    }),
  cancel: t.procedure.input(z.object({ guildId: discordEventId, id: z.string() })).mutation(async ({ ctx, input }) => {
    await requireEconomyManager(ctx, input.guildId, 'EVENTS');
    return economyTransaction(ctx.prisma, async tx => {
      const event = await tx.communityEvent.findFirst({ where: { id: input.id, guildId: input.guildId } });
      if (!event) throw new TRPCError({ code: "NOT_FOUND", message: "This event no longer exists or is not available here. Refresh the list." });
      await tx.communityEvent.update({ where: { id: event.id }, data: { cancelled: true } });
      if (event.announcementId) {
        await tx.scheduledPost.updateMany({ where: { id: event.announcementId }, data: { enabled: false } });
        await tx.scheduledDelivery.updateMany({ where: { scheduleId: event.announcementId, status: 'PENDING' }, data: { status: 'CANCELLED' } });
      }
      const reminders = { id: { startsWith: `event-rsvp:${event.id}:` }, kind: 'REMINDER' };
      await tx.scheduledPost.updateMany({ where: reminders, data: { enabled: false } });
      await tx.scheduledDelivery.updateMany({ where: { schedule: reminders, status: 'PENDING' }, data: { status: 'CANCELLED' } });
      await recordDashboardActivity(tx, ctx.session, input.guildId, { kind: 'COMMUNITY_CHANGE', before: { eventId: event.id }, after: { cancelled: true } });
      return { cancelled: true };
    });
  }),
  rsvp: t.procedure.input(z.object({ id: z.string(), response: z.enum(['GOING', 'INTERESTED', 'CANCELLED']), remindMe: z.boolean().default(false) })).mutation(async ({ ctx, input }) => {
    const { userId, guildId } = await requireCommunityMember(ctx);
    return economyTransaction(ctx.prisma, async tx => {
      const event = await tx.communityEvent.findFirst({ where: { id: input.id, guildId, cancelled: false, startsAt: { gt: new Date() } } });
      if (!event) throw new TRPCError({ code: 'BAD_REQUEST', message: 'This event is closed.' });
      const key = { eventId_userDiscordId: { eventId: event.id, userDiscordId: userId } };
      const previous = await tx.eventRsvp.findUnique({ where: key });
      if (input.response === 'GOING' && previous?.response !== 'GOING' && event.capacity > 0 &&
          await tx.eventRsvp.count({ where: { eventId: event.id, response: 'GOING' } }) >= event.capacity)
        throw new TRPCError({ code: 'CONFLICT', message: 'This event is full.' });
      const reminderId = `event-rsvp:${event.id}:${userId}`;
      const remindMe = input.response === 'GOING' && input.remindMe;
      if (remindMe) {
        const existing = await tx.scheduledPost.findUnique({ where: { id: reminderId } });
        if (!existing?.enabled && await tx.scheduledPost.count({ where: { ownerDiscordId: userId, kind: 'REMINDER', enabled: true } }) >= 100)
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Keep at most 100 active personal reminders.' });
        // A fixed occurrence keeps repeated RSVP requests from generating new sends.
        const nextAt = new Date(Math.max(event.createdAt.getTime() + 1000, event.startsAt.getTime() - event.reminderMinutes * 60000));
        await tx.scheduledPost.upsert({ where: { id: reminderId }, create: { id: reminderId, ownerDiscordId: userId, kind: 'REMINDER',
          title: 'Event reminder: ' + event.title, content: event.description + '\nStarts <t:' + Math.floor(event.startsAt.getTime() / 1000) + ':F>.', nextAt },
          update: { enabled: true } });
        await tx.scheduledDelivery.updateMany({ where: { scheduleId: reminderId, status: 'CANCELLED' }, data: { status: 'PENDING', error: null } });
      } else {
        await tx.scheduledPost.updateMany({ where: { id: reminderId }, data: { enabled: false } });
        await tx.scheduledDelivery.updateMany({ where: { scheduleId: reminderId, status: 'PENDING' }, data: { status: 'CANCELLED' } });
      }
      return tx.eventRsvp.upsert({ where: key, create: { eventId: event.id, userDiscordId: userId, response: input.response, remindMe },
        update: { response: input.response, remindMe } });
    });
  }),
  roster: t.procedure.input(z.object({ guildId: discordEventId, id: z.string(), cursor: discordEventId.optional() })).query(async ({ ctx, input }) => {
    await requireEconomyManager(ctx, input.guildId, 'EVENTS');
    if (!await ctx.prisma.communityEvent.findFirst({ where: { id: input.id, guildId: input.guildId } })) throw new TRPCError({ code: "NOT_FOUND", message: "This event no longer exists or is not available here. Refresh the list." });
    const rows = await ctx.prisma.eventRsvp.findMany({ where: { eventId: input.id,
      ...(input.cursor ? { userDiscordId: { gt: input.cursor } } : {}) }, orderBy: { userDiscordId: 'asc' }, take: 26 });
    return { members: rows.slice(0, 25), nextCursor: rows.length > 25 ? rows[24]!.userDiscordId : undefined };
  }),
  attendance: t.procedure.input(z.object({ guildId: discordEventId, id: z.string(), userId: discordEventId, attended: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      await requireEconomyManager(ctx, input.guildId, 'EVENTS');
      return economyTransaction(ctx.prisma, async tx => {
        const event = await tx.communityEvent.findFirst({ where: { id: input.id, guildId: input.guildId, cancelled: false, startsAt: { lte: new Date() } } });
        if (!event) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Attendance can be recorded after an event starts.' });
        const previous = await tx.eventRsvp.findUnique({ where: { eventId_userDiscordId: { eventId: event.id, userDiscordId: input.userId } } });
        if (!previous || previous.response !== 'GOING') throw new TRPCError({ code: 'NOT_FOUND', message: 'A Going RSVP is required.' });
        if (Boolean(previous.attendedAt) === input.attended) return { saved: true };
        await tx.eventRsvp.updateMany({ where: { eventId: event.id, userDiscordId: input.userId, response: 'GOING' },
          data: { attendedAt: input.attended ? new Date() : null } });
        await recordDashboardActivity(tx, ctx.session, input.guildId, { kind: 'COMMUNITY_CHANGE',
          before: { eventId: event.id, userId: input.userId }, after: { attended: input.attended } });
        return { saved: true };
      });
    }),
});
