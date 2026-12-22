import { botProcedure, t } from '../trpc';
import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import { economyTransaction } from '../economy';

function reminderResponse<T extends { scheduledAt: Date | null }>(reminder: T) {
  return { ...reminder, dateTime: reminder.scheduledAt?.toISOString() ?? null };
}
export const reminderRouter = t.router({
  getAll: botProcedure.query(async ({ ctx }) => {
    const reminders = await ctx.prisma.reminder.findMany();

    return { reminders: reminders.map(reminder => ({ ...reminderResponse(reminder), userId: reminder.userDiscordId })) };
  }),
  getReminder: botProcedure
    .input(
      z.object({
        userId: z.string(),
        event: z.string()
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { userId, event } = input;

      const reminder = await ctx.prisma.reminder.findFirst({
        where: {
          userDiscordId: userId,
          event
        },
        include: { user: { select: { discordId: true, timeOffset: true } } }
      });

      return { reminder: reminder && { ...reminderResponse(reminder), userId: reminder.userDiscordId } };
    }),
  getByUserId: botProcedure
    .input(
      z.object({
        userId: z.string()
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { userId } = input;

      const reminders = await ctx.prisma.reminder.findMany({
        where: {
          userDiscordId: userId
        },
        select: {
          event: true,
          scheduledAt: true,
          description: true
        },
        orderBy: {
          id: 'asc'
        }
      });

      return { reminders: reminders.map(reminderResponse) };
    }),
  create: botProcedure
    .input(
      z.object({
        userId: z.string(),
        event: z.string(),
        description: z.nullable(z.string()),
        dateTime: z.string().optional(),
        scheduledAt: z.date().optional(),
        repeat: z.nullable(z.string()),
        timeOffset: z.number()
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { userId, event, description, dateTime, repeat, timeOffset } =
        input;
      const scheduledAt = input.scheduledAt ?? parseReminderDate(dateTime ?? '');
      if (!scheduledAt || scheduledAt.getUTCFullYear() < 1 || scheduledAt.getUTCFullYear() > 9999) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Provide a reminder timestamp with an explicit time zone.' });
      }

      const recurrence = { hourly: 60, daily: 1440, weekly: 10080 }[repeat?.toLowerCase() ?? ''];
      if (repeat && repeat !== 'none' && !recurrence) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Repeat must be hourly, daily, weekly, or none.' });
      const reminder = await economyTransaction(ctx.prisma, async tx => {
      const saved = await tx.reminder.create({
        data: {
          event,
          description,
          scheduledAt,
          repeat,
          timeOffset,
          user: { connect: { discordId: userId } }
        }
      });
      await tx.scheduledPost.create({ data: { id: 'legacy-reminder:' + saved.id, legacyReminderId: saved.id, ownerDiscordId: userId,
        kind: 'REMINDER', title: event, content: description ?? '', nextAt: scheduledAt, repeatMinutes: recurrence ?? null,
        timeZone: timeOffset === 8 ? 'Asia/Manila' : 'UTC' } });
      return saved;
      });

      return { reminder: { ...reminderResponse(reminder), userId: reminder.userDiscordId } };
    }),
  delete: botProcedure
    .input(
      z.object({
        userId: z.string(),
        event: z.string()
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { userId, event } = input;

      const reminder = await economyTransaction(ctx.prisma, async tx => {
      const posts = await tx.scheduledPost.findMany({ where: { ownerDiscordId: userId, kind: 'REMINDER', title: event, legacyReminderId: { not: null } }, select: { id: true } });
      await tx.scheduledPost.updateMany({ where: { id: { in: posts.map(post => post.id) } }, data: { enabled: false } });
      await tx.scheduledDelivery.updateMany({ where: { scheduleId: { in: posts.map(post => post.id) }, status: 'PENDING' }, data: { status: 'CANCELLED' } });
      return tx.reminder.deleteMany({
        where: {
          userDiscordId: userId,
          event
        }
      });
      });

      return { reminder };
    })
});

function parseReminderDate(value: string) {
  const text = value.trim();
  if (/^\d{11,15}$/.test(text)) return new Date(Number(text));
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/.test(text)) {
    const day = new Date(text.slice(0, 10) + 'T00:00:00Z');
    if (Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === text.slice(0, 10)) {
      const date = new Date(text);
      if (Number.isFinite(date.getTime())) return date;
    }
  }
  return null;
}
