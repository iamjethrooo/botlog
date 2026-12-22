import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { t, botProcedure } from "../trpc";
import { sessionUser } from "../memberAccess";
import { requireEconomyManager } from "../guildAccess";
import { economyTransaction, discordEventId } from "../economy";
import { recordDashboardActivity } from "../dashboardActivity";
import { fetchGuildChannels } from "../guildFeatureHealth";
import type { ScheduledPost } from "@prisma/client";
import { timestampCursor, timestampBoundary, encodeTimestampCursor } from '../pagination';

const timeZone = z
  .string()
  .max(80)
  .refine((value) => {
    try {
      new Intl.DateTimeFormat("en", { timeZone: value });
      return true;
    } catch {
      return false;
    }
  }, "Choose a valid IANA time zone.");
const draft = z.object({
  id: z.string().optional(),
  requestId: z.string().uuid().optional(),
  title: z.string().trim().min(1).max(100),
  content: z.string().trim().max(1800),
  nextAt: z.date(),
  timeZone,
  repeatMinutes: z.number().int().min(60).max(525600).nullable(),
  enabled: z.boolean(),
});

function validateNextOccurrence(nextAt: Date) {
  if (nextAt.getTime() <= Date.now() || nextAt.getUTCFullYear() >= 9999)
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Choose a future time.' });
}

function verifyCreationReplay(
  previous: ScheduledPost,
  input: z.infer<typeof draft>
) {
  if (
    previous.title !== input.title ||
    previous.content !== input.content ||
    previous.timeZone !== input.timeZone ||
    previous.nextAt.getTime() !== input.nextAt.getTime() ||
    previous.repeatMinutes !== input.repeatMinutes
  ) {
    throw new TRPCError({
      code: "CONFLICT",
      message:
        "This creation request already exists. Review the saved schedule or retry its original details.",
    });
  }
}

export const scheduleRouter = t.router({
  list: t.procedure
    .input(z.object({
      guildId: discordEventId.optional(),
      view: z.enum(["active", "history"]).default("active"),
      cursor: timestampCursor.optional(),
    }))
    .query(async ({ ctx, input }) => {
      const user = sessionUser(ctx);
      if (input.guildId) await requireEconomyManager(ctx, input.guildId, 'ANNOUNCEMENTS');
      const posts = await ctx.prisma.scheduledPost.findMany({
        where: {
          ...(input.guildId
            ? { kind: "ANNOUNCEMENT", guildId: input.guildId }
            : { kind: "REMINDER", ownerDiscordId: user.discordId }),
          enabled: input.view === "active",
          ...(input.cursor ? { AND: [timestampBoundary(input.cursor, 'createdAt')] } : {}),
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 26,
        include: { deliveries: { orderBy: { occurrenceAt: "desc" }, take: 1 } },
      });
      return {
        posts: posts.slice(0, 25),
        nextCursor: posts.length > 25 ? encodeTimestampCursor(posts[24]!, posts[24]!.createdAt) : undefined,
      };
    }),
  mine: t.procedure.query(async ({ ctx }) => {
    const user = sessionUser(ctx);
    return ctx.prisma.scheduledPost.findMany({
      where: { kind: "REMINDER", ownerDiscordId: user.discordId },
      orderBy: { createdAt: "desc" },
      take: 100,
      include: { deliveries: { orderBy: { occurrenceAt: "desc" }, take: 1 } },
    });
  }),
  announcements: t.procedure
    .input(z.object({ guildId: discordEventId }))
    .query(async ({ ctx, input }) => {
      await requireEconomyManager(ctx, input.guildId, 'ANNOUNCEMENTS');
      return ctx.prisma.scheduledPost.findMany({
        where: { kind: "ANNOUNCEMENT", guildId: input.guildId },
        orderBy: { createdAt: "desc" },
        take: 100,
        include: { deliveries: { orderBy: { occurrenceAt: "desc" }, take: 1 } },
      });
    }),
  saveReminder: t.procedure.input(draft).mutation(async ({ ctx, input }) => {
    const user = sessionUser(ctx);
    return economyTransaction(ctx.prisma, async (tx) => {
      if (!input.id && !input.requestId)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "A creation request ID is required.",
        });
      if (!input.id && input.requestId) {
        const previous = await tx.scheduledPost.findUnique({
          where: { id: input.requestId },
        });
        if (previous) {
          if (
            previous.ownerDiscordId !== user.discordId ||
            previous.kind !== "REMINDER"
          )
            throw new TRPCError({ code: "CONFLICT", message: "This request conflicts with an existing operation. Refresh to check its status before submitting again." });
          verifyCreationReplay(previous, input);
          return previous;
        }
      }
      validateNextOccurrence(input.nextAt);
      const before = input.id
        ? await tx.scheduledPost.findFirst({
            where: {
              id: input.id,
              ownerDiscordId: user.discordId,
              kind: "REMINDER",
            },
          })
        : null;
      if (input.id && !before) throw new TRPCError({ code: "NOT_FOUND", message: "This scheduled delivery no longer exists or is not available here. Refresh the list." });
      if (
        input.enabled && !before?.enabled &&
        (await tx.scheduledPost.count({
          where: {
            ownerDiscordId: user.discordId,
            kind: "REMINDER",
            enabled: true,
          },
        })) >= 100
      )
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Keep at most 100 active reminders.",
        });
      const { id, requestId, ...data } = input;
      if (id)
        await tx.scheduledDelivery.updateMany({
          where: { scheduleId: id, status: "PENDING" },
          data: { status: "CANCELLED" },
        });
      return id
        ? tx.scheduledPost.update({ where: { id }, data })
        : tx.scheduledPost.create({
            data: {
              id: requestId,
              ...data,
              kind: "REMINDER",
              ownerDiscordId: user.discordId,
            },
          });
    });
  }),
  saveAnnouncement: t.procedure
    .input(draft.extend({ guildId: discordEventId, channelId: discordEventId }))
    .mutation(async ({ ctx, input }) => {
      await requireEconomyManager(ctx, input.guildId, 'ANNOUNCEMENTS');
      const channels = await fetchGuildChannels(input.guildId);
      if (
        !channels.some(
          (channel) =>
            channel.id === input.channelId && [0, 5].includes(channel.type)
        )
      )
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Choose a text channel in this server.",
        });
      return economyTransaction(ctx.prisma, async (tx) => {
        if (!input.id && !input.requestId)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "A creation request ID is required.",
          });
        if (!input.id && input.requestId) {
          const previous = await tx.scheduledPost.findUnique({
            where: { id: input.requestId },
          });
          if (previous) {
            if (
              previous.guildId !== input.guildId ||
              previous.kind !== "ANNOUNCEMENT"
            )
              throw new TRPCError({ code: "CONFLICT", message: "This request conflicts with an existing operation. Refresh to check its status before submitting again." });
            if (previous.channelId !== input.channelId)
              throw new TRPCError({
                code: "CONFLICT",
                message: "Retry the original channel.",
              });
            verifyCreationReplay(previous, input);
            return previous;
          }
        }
        validateNextOccurrence(input.nextAt);
        const before = input.id
          ? await tx.scheduledPost.findFirst({
              where: {
                id: input.id,
                guildId: input.guildId,
                kind: "ANNOUNCEMENT",
              },
            })
          : null;
        if (input.id && !before) throw new TRPCError({ code: "NOT_FOUND", message: "This scheduled delivery no longer exists or is not available here. Refresh the list." });
        if (
          input.enabled && !before?.enabled &&
          (await tx.scheduledPost.count({
            where: { guildId: input.guildId, kind: 'ANNOUNCEMENT', enabled: true },
          })) >= 100
        )
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Keep at most 100 active announcements.",
          });
        const { id, requestId, ...data } = input;
        if (id)
          await tx.scheduledDelivery.updateMany({
            where: { scheduleId: id, status: "PENDING" },
            data: { status: "CANCELLED" },
          });
        const saved = id
          ? await tx.scheduledPost.update({ where: { id }, data })
          : await tx.scheduledPost.create({
              data: {
                id: requestId,
                ...data,
                kind: "ANNOUNCEMENT",
                ownerDiscordId: sessionUser(ctx).discordId,
              },
            });
        await recordDashboardActivity(tx, ctx.session, input.guildId, {
          kind: "SCHEDULE_CHANGE",
          before: before ? { id: before.id, title: before.title } : {},
          after: {
            id: saved.id,
            title: saved.title,
            nextAt: saved.nextAt.toISOString(),
            repeatMinutes: saved.repeatMinutes,
          },
        });
        return saved;
      });
    }),
  cancel: t.procedure
    .input(z.object({ id: z.string(), guildId: discordEventId.optional() }))
    .mutation(async ({ ctx, input }) => {
      const user = sessionUser(ctx);
      if (input.guildId) await requireEconomyManager(ctx, input.guildId, 'ANNOUNCEMENTS');
      return economyTransaction(ctx.prisma, async (tx) => {
        const before = await tx.scheduledPost.findFirst({
          where: {
            id: input.id,
            ...(input.guildId
              ? { guildId: input.guildId, kind: "ANNOUNCEMENT" }
              : { ownerDiscordId: user.discordId, kind: "REMINDER" }),
          },
        });
        if (!before) throw new TRPCError({ code: "NOT_FOUND", message: "This scheduled delivery no longer exists or is not available here. Refresh the list." });
        await tx.scheduledPost.update({
          where: { id: before.id },
          data: { enabled: false },
        });
        await tx.scheduledDelivery.updateMany({
          where: { scheduleId: before.id, status: "PENDING" },
          data: { status: "CANCELLED" },
        });
        if (input.guildId)
          await recordDashboardActivity(tx, ctx.session, input.guildId, {
            kind: "SCHEDULE_CHANGE",
            before: { id: before.id, enabled: before.enabled },
            after: { enabled: false },
          });
        return {
          cancelled: true,
          note: "A delivery already being sent may still arrive.",
        };
      });
    }),
  prepareDue: botProcedure.mutation(async ({ ctx }) =>
    economyTransaction(ctx.prisma, async (tx) => {
      const now = new Date();
      const due = await tx.scheduledPost.findMany({
        where: { enabled: true, nextAt: { lte: now } },
        orderBy: { nextAt: "asc" },
        take: 20,
      });
      for (const post of due) {
        await tx.scheduledDelivery.upsert({
          where: {
            scheduleId_occurrenceAt: {
              scheduleId: post.id,
              occurrenceAt: post.nextAt,
            },
          },
          update: {},
          create: { scheduleId: post.id, occurrenceAt: post.nextAt },
        });
        const interval = post.repeatMinutes ? post.repeatMinutes * 60000 : null;
        const nextAt = interval
          ? new Date(
              post.nextAt.getTime() +
                (Math.floor(
                  (now.getTime() - post.nextAt.getTime()) / interval
                ) +
                  1) *
                  interval
            )
          : post.nextAt;
        await tx.scheduledPost.update({
          where: { id: post.id },
          data: { enabled: Boolean(interval), nextAt },
        });
      }
      return { prepared: due.length };
    })
  ),
  pending: botProcedure.query(({ ctx }) =>
    ctx.prisma.scheduledDelivery.findMany({
      where: {
        status: { in: ["PENDING", "SENDING", "UNCERTAIN"] },
        OR: [{ error: null }, { updatedAt: { lte: new Date(Date.now() - 30_000) } }],
      },
      include: { schedule: true },
      orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
      take: 20,
    })
  ),
  begin: botProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const changed = await ctx.prisma.scheduledDelivery.updateMany({
        where: { id: input.id, status: "PENDING" },
        data: { status: "SENDING", error: null },
      });
      return { claimed: changed.count === 1 };
    }),
  progress: botProcedure
    .input(
      z.object({
        id: z.string(),
        status: z.enum(["PENDING", "SENT", "UNCERTAIN", "FAILED"]),
        messageId: discordEventId.optional(),
        error: z.string().max(300).nullable().optional(),
      })
    )
    .mutation(({ ctx, input }) => {
      const { id, ...data } = input;
      // A delayed lookup must not revive a cancelled delivery or downgrade a
      // confirmed send after its response was lost.
      return ctx.prisma.scheduledDelivery.updateMany({
        where: {
          id,
          status: { in: data.status === "PENDING"
            ? ["PENDING"] : ["PENDING", "SENDING", "UNCERTAIN"] },
        },
        data,
      });
    }),
});
