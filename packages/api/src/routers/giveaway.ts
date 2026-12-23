import { TRPCError } from "@trpc/server";
import { botProcedure, t } from "../trpc";
import { z } from "zod";
import { discordEventId, economyError, economyTransaction, recordEconomyFlow, setWalletContext } from "../economy";
import { requireEconomyManager } from '../guildAccess';
import { recordDashboardActivity } from '../dashboardActivity';

const fee = z.union([z.string().trim().min(1).transform(Number), z.number()])
  .pipe(z.number().int().nonnegative().max(2147483647));
const endTime = z.union([z.string().trim().min(1).transform(Number), z.date().transform(Number)])
  .pipe(z.number().int().max(253402300799000))
  .refine(value => value > Date.now(), "End time must be in the future")
  .transform(value => new Date(value));
const entryLimit = z.number().int().min(1).max(2147483647);

function giveawayResponse<T extends { maxEntriesPerUser: number; entryFeeCoins: number | null; endsAtTimestamp: Date | null; startedAt: Date | null }>(row: T) {
  return { ...row, numOfEntries: row.maxEntriesPerUser,
    entryFee: row.entryFeeCoins === null ? null : String(row.entryFeeCoins),
    endsAt: String(row.endsAtTimestamp?.getTime() ?? 0),
    dateStarted: String((row.startedAt?.getTime() ?? 0) / 1000) };
}

function entryResponse<T extends { userDiscordId: string }>(row: T) {
  return { ...row, userId: row.userDiscordId };
}

export const giveawayRouter = t.router({
  management: t.procedure.input(z.object({ guildId: discordEventId, cursor: z.string().optional(),
    status: z.enum(['all', 'active', 'ended']).default('all') })).query(async ({ ctx, input }) => {
    await requireEconomyManager(ctx, input.guildId, 'GIVEAWAYS');
    const rows = await ctx.prisma.giveaway.findMany({ where: { guildId: input.guildId,
      ...(input.cursor ? { giveawayId: { lt: input.cursor } } : {}),
      ...(input.status === 'all' ? {} : { ended: input.status === 'ended' }),
    }, orderBy: { giveawayId: 'desc' }, take: 26, include: { _count: { select: { entries: true } } } });
    const requests = await ctx.prisma.giveawayRequest.findMany({ where: { guildId: input.guildId }, orderBy: { createdAt: 'desc' }, take: 10 });
    return { giveaways: rows.slice(0, 25), nextCursor: rows.length > 25 ? rows[24]!.giveawayId : undefined, requests };
  }),
  participantsPage: t.procedure.input(z.object({ guildId: discordEventId, giveawayId: z.string(), cursor: z.string().optional() }))
    .query(async ({ ctx, input }) => {
      await requireEconomyManager(ctx, input.guildId, 'GIVEAWAYS');
      const giveaway = await ctx.prisma.giveaway.findFirst({ where: { giveawayId: input.giveawayId, guildId: input.guildId }, select: { giveawayId: true } });
      if (!giveaway) throw new TRPCError({ code: "NOT_FOUND", message: "This giveaway no longer exists or is not available here. Refresh the list." });
      const rows = await ctx.prisma.giveawayEntry.groupBy({ by: ['userDiscordId'], where: { giveawayId: input.giveawayId,
        ...(input.cursor ? { userDiscordId: { gt: input.cursor } } : {}) }, _count: { _all: true },
        orderBy: { userDiscordId: 'asc' }, take: 26 });
      return { participants: rows.slice(0, 25), nextCursor: rows.length > 25 ? rows[24]!.userDiscordId : undefined };
    }),
  queueCreate: t.procedure.input(z.object({ guildId: discordEventId, requestId: z.string().uuid(), channelId: discordEventId,
    prize: z.string().trim().min(1).max(256), endsAt: endTime, entryFee: fee, numOfWinners: z.number().int().min(1).max(100), maxEntriesPerUser: entryLimit }))
    .mutation(async ({ ctx, input }) => {
      await requireEconomyManager(ctx, input.guildId, 'GIVEAWAYS');
      const { requestId, endsAt, ...payload } = input;
      const savedPayload = { ...payload, endsAt: endsAt.toISOString(), hostId: ctx.session!.user!.discordId };
      return economyTransaction(ctx.prisma, async tx => {
        const existing = await tx.giveawayRequest.findUnique({ where: { id: requestId } });
        if (existing) {
          if (existing.guildId !== input.guildId) throw new TRPCError({ code: 'FORBIDDEN' });
          if (existing.action !== 'CREATE' || JSON.stringify(existing.payload) !== JSON.stringify(savedPayload)) {
            // JSON object key ordering is not stable after a PostgreSQL JSONB round trip.
            const previous = existing.payload as Record<string, unknown>;
            if (existing.action !== 'CREATE' || Object.entries(savedPayload).some(([key, value]) => previous[key] !== value)) {
              throw new TRPCError({ code: 'CONFLICT', message: 'This request ID was already used. Retry its original details.' });
            }
          }
          return existing;
        }
        const request = await tx.giveawayRequest.create({ data: { id: requestId, guildId: input.guildId, action: 'CREATE',
          payload: savedPayload } });
        await recordDashboardActivity(tx, ctx.session, input.guildId, { kind: 'GIVEAWAY_CHANGE', before: {}, after: { requestId, prize: input.prize, action: 'CREATE' } });
        return request;
      });
    }),
  requestEnd: t.procedure.input(z.object({ guildId: discordEventId, giveawayId: z.string() })).mutation(async ({ ctx, input }) => {
    await requireEconomyManager(ctx, input.guildId, 'GIVEAWAYS');
    return economyTransaction(ctx.prisma, async tx => {
      const now = new Date();
      const changed = await tx.giveaway.updateMany({ where: { giveawayId: input.giveawayId, guildId: input.guildId, ended: false },
        data: { endsAtTimestamp: now } });
      if (!changed.count) throw new TRPCError({ code: 'NOT_FOUND', message: 'Active giveaway not found.' });
      await recordDashboardActivity(tx, ctx.session, input.guildId, { kind: 'GIVEAWAY_CHANGE',
        before: { giveawayId: input.giveawayId, ended: false }, after: { endRequested: true } });
      return { queued: true };
    });
  }),
  queueReroll: t.procedure.input(z.object({ guildId: discordEventId, giveawayId: z.string(), requestId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      await requireEconomyManager(ctx, input.guildId, 'GIVEAWAYS');
      return economyTransaction(ctx.prisma, async tx => {
        const giveaway = await tx.giveaway.findFirst({ where: { giveawayId: input.giveawayId, guildId: input.guildId, ended: true } });
        if (!giveaway) throw new TRPCError({ code: 'NOT_FOUND', message: 'Completed giveaway not found.' });
        const existing = await tx.giveawayRequest.findUnique({ where: { id: input.requestId } });
        if (existing) {
          if (existing.guildId !== input.guildId || existing.action !== 'REROLL' ||
              (existing.payload as { giveawayId?: string }).giveawayId !== input.giveawayId) {
            throw new TRPCError({ code: 'CONFLICT', message: 'This request ID was already used for a different action.' });
          }
          return existing;
        }
        await recordDashboardActivity(tx, ctx.session, input.guildId, { kind: 'GIVEAWAY_CHANGE',
          before: { giveawayId: input.giveawayId }, after: { rerollRequested: true, requestId: input.requestId } });
        return tx.giveawayRequest.upsert({ where: { id: input.requestId }, update: {}, create: {
          id: input.requestId, guildId: input.guildId, action: 'REROLL', payload: { giveawayId: input.giveawayId },
        } });
      });
    }),
  pendingRequests: botProcedure.query(({ ctx }) => ctx.prisma.giveawayRequest.findMany({
    where: { status: { in: ['PENDING', 'DRAWN', 'SENDING', 'PUBLISHED'] } }, orderBy: { updatedAt: 'asc' }, take: 10,
  })),
  noteRequestError: botProcedure.input(z.object({ id: z.string(), error: z.string().max(300) }))
    .mutation(({ ctx, input }) => ctx.prisma.giveawayRequest.update({ where: { id: input.id }, data: { error: input.error } })),
  requestProgress: botProcedure.input(z.object({ id: z.string(), status: z.enum(['PENDING', 'DRAWN', 'SENDING', 'PUBLISHED', 'DONE', 'FAILED']),
    messageId: discordEventId.optional(), winners: z.array(discordEventId).max(100).optional(), error: z.string().max(300).nullable().optional() }))
    .mutation(({ ctx, input }) => { const { id, ...data } = input; return ctx.prisma.giveawayRequest.update({ where: { id }, data }); }),
  // #region Create
  create: botProcedure
    .input(
      z.object({
        messageId: z.string(),
        giveawayId: z.string(),
        hostId: z.string(),
        entryFee: fee,
        prize: z.string().min(1).max(256),
        numOfWinners: z.number().int().min(1).max(100),
        numOfEntries: entryLimit.optional(),
        maxEntriesPerUser: entryLimit.optional(),
        endsAt: endTime,
        dateStarted: z.string().optional(),
        startedAt: z.date().optional(),
        guildId: z.string().min(1).optional(),
        channelId: z.string().min(1).optional(),
      }).refine(input => (input.guildId === undefined) === (input.channelId === undefined),
        "Giveaway guild and channel must be supplied together")
        .refine(input => input.maxEntriesPerUser !== undefined || input.numOfEntries !== undefined,
          "An entry limit is required")
    )
    .mutation(async ({ ctx, input }) => {
      const {
        messageId,
        giveawayId,
        hostId,
        entryFee,
        prize,
        numOfWinners,
        maxEntriesPerUser,
        numOfEntries,
        endsAt,
        guildId,
        channelId,
      } = input;
      const startMillis = input.startedAt?.getTime() ?? (input.dateStarted === undefined ? Date.now() : Number(input.dateStarted) * 1000);
      if (!Number.isSafeInteger(startMillis) || startMillis <= 0 || startMillis > 253402300799000) economyError('Provide a valid giveaway start timestamp.');
      const startedAt = new Date(startMillis);

      const giveaway = await ctx.prisma.giveaway.create({
        data: {
          messageId,
          giveawayId,
          hostId,
          entryFeeCoins: entryFee,
          prize,
          numOfWinners,
          maxEntriesPerUser: maxEntriesPerUser ?? numOfEntries,
          endsAtTimestamp: endsAt,
          startedAt,
          guildId,
          channelId,
        },
      });

      return giveawayResponse(giveaway);
    }),

  addEntry: botProcedure
    .input(
      z.object({
        giveawayId: z.string(),
        userId: z.string(),
        guildId: discordEventId.optional(),
        eventId: discordEventId.optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { giveawayId, userId } = input;
      return economyTransaction(ctx.prisma, async (tx) => {
        const giveaway = await tx.giveaway.findUnique({ where: { giveawayId } });
        if (!giveaway) return { status: "missing" as const };
        if (giveaway.guildId && input.guildId && giveaway.guildId !== input.guildId) return { status: "missing" as const };
        if (giveaway.ended) return { status: "ended" as const };
        // Serialize entry against the completion snapshot using the existing
        // giveaway row. No state transition or Discord work occurs here.
        await tx.giveaway.update({ where: { giveawayId }, data: { ended: false } });
        const endsAt = Number(giveaway.endsAtTimestamp);
        if (Date.now() >= endsAt)
          return { status: "ended" as const };
        const price = fee.safeParse(giveaway.entryFeeCoins);
        if (!price.success) economyError("This giveaway has an invalid entry fee. Ask an administrator to correct it.");
        if (!Number.isSafeInteger(endsAt) || endsAt <= 0) economyError("This giveaway has an invalid end time. Ask an administrator to correct it.");
        if (!Number.isInteger(giveaway.maxEntriesPerUser) || giveaway.maxEntriesPerUser < 1) economyError("This giveaway has an invalid per-member entry limit. Ask an administrator to correct it.");
        const entry = { giveawayId, userDiscordId: userId };
        const count = await tx.giveawayEntry.count({ where: entry });
        if (count >= giveaway.maxEntriesPerUser) return { status: "cap" as const };
        await setWalletContext(tx, { kind: 'giveaway_fee', guildId: giveaway.guildId ?? input.guildId,
          eventId: input.eventId, actorDiscordId: userId });
        const paid = await tx.user.updateMany({
          where: { discordId: userId, cash: { gte: price.data } },
          data: { cash: { decrement: price.data } },
        });
        if (!paid.count) return { status: "funds" as const };
        await tx.giveawayEntry.create({ data: entry });
        await recordEconomyFlow(tx, giveaway.guildId ?? input.guildId, "giveaway_fee", { supply: -price.data });
        return { status: "joined" as const };
      });
    }),
  // #endregion

  // #region Read
  getCompletionEntries: botProcedure
    .input(z.object({ giveawayId: z.string() }))
    .mutation(async ({ ctx, input }) => economyTransaction(ctx.prisma, async (tx) => {
      const giveaway = await tx.giveaway.findUnique({ where: input });
      const endsAt = Number(giveaway?.endsAtTimestamp);
      if (!giveaway || giveaway.ended || !Number.isSafeInteger(endsAt) || endsAt <= 0 || Date.now() < endsAt)
        economyError("This giveaway is not ready to finish. Check its end time and current status.");
      await tx.giveaway.update({ where: input, data: { ended: false } });
      return (await tx.giveawayEntry.findMany({ where: input })).map(entryResponse);
    })),
  getAll: botProcedure.query(async ({ ctx }) => {
    const all = await ctx.prisma.giveaway.findMany();

    return all.map(giveawayResponse);
  }),
  getActive: botProcedure.query(async ({ ctx }) => {
    const active = await ctx.prisma.giveaway.findMany({
      where: {
        ended: false,
      },
    });

    return active.map(giveawayResponse);
  }),
  recordLegacyLocation: botProcedure
    .input(z.object({
      giveawayId: z.string().min(1),
      messageId: z.string().min(1),
      guildId: z.string().min(1),
      channelId: z.string().min(1),
    }))
    .mutation(async ({ ctx, input }) => {
      const { giveawayId, messageId, guildId, channelId } = input;
      const changed = await ctx.prisma.giveaway.updateMany({
        where: { giveawayId, messageId, guildId: null, channelId: null },
        data: { guildId, channelId },
      });
      if (changed.count) return;
      const current = await ctx.prisma.giveaway.findUnique({ where: { giveawayId } });
      if (current?.messageId !== messageId || current.guildId !== guildId || current.channelId !== channelId) {
        throw new TRPCError({ code: "CONFLICT", message: "This giveaway's destination changed during the request. Refresh before trying again." });
      }
    }),
  getById: botProcedure
    .input(
      z.object({
        giveawayId: z.string(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { giveawayId } = input;
      const giveaway = await ctx.prisma.giveaway.findUnique({ where: { giveawayId } });

      return giveaway && giveawayResponse(giveaway);
    }),
  getEntries: botProcedure
    .input(
      z.object({
        giveawayId: z.string(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { giveawayId } = input;

      const entries = await ctx.prisma.giveawayEntry.findMany({
        where: {
          giveawayId: giveawayId,
        },
      });

      return entries.map(entryResponse);
    }),
  getParticipants: botProcedure
    .input(
      z.object({
        giveawayId: z.string(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { giveawayId } = input;

      const participants = await ctx.prisma.giveawayEntry.findMany({
        where: {
          giveawayId: giveawayId,
        },
        distinct: "userDiscordId",
      });

      return participants.map(entryResponse);
    }),
  // #endregion

  // #region Update
  endGiveaway: botProcedure
    .input(z.object({ giveawayId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const { giveawayId } = input;

      const giveaway = await ctx.prisma.giveaway.updateMany({
        where: {
          giveawayId,
          ended: false,
        },
        data: { ended: true },
      });

      return giveaway;
    }),
  // #endregion

  // #region Delete
  delete: botProcedure
    .input(
      z.object({
        giveawayId: z.string(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      try {
        return await ctx.prisma.giveaway.deleteMany({ where: input });
      } catch (error) {
        if ((error as { code?: string })?.code === "P2003") {
          throw new TRPCError({ code: "CONFLICT", message: "A giveaway with entries cannot be deleted." });
        }
        throw error;
      }
    }),
  // #endregion
});
