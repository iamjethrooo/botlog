import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { t, botProcedure } from "../trpc";
import { requireEconomyManager } from "../guildAccess";
import { sessionUser } from "../memberAccess";
import {
  discordEventId,
  economyInteger,
  economyOperation,
  economyTransaction,
  recordEconomyFlow,
  economyError,
} from "../economy";
import { recordDashboardActivity } from "../dashboardActivity";

export const recoveryRouter = t.router({
  currentBalance: t.procedure
    .input(z.object({ guildId: discordEventId, userId: discordEventId }))
    .query(async ({ ctx, input }) => {
      await requireEconomyManager(ctx, input.guildId);
      return ctx.prisma.user.findUnique({
        where: { discordId: input.userId },
        select: { cash: true },
      });
    }),
  list: t.procedure
    .input(
      z.object({
        guildId: discordEventId,
        cursor: z.string().optional(),
        includeClosed: z.boolean().default(false),
      })
    )
    .query(async ({ ctx, input }) => {
      await requireEconomyManager(ctx, input.guildId);
      const rows = await ctx.prisma.recoveryAction.findMany({
        where: {
          guildId: input.guildId,
          ...(!input.includeClosed
            ? { status: { notIn: ["DONE", "REFUNDED", "RESOLVED"] } }
            : {}),
          ...(input.cursor ? { id: { lt: input.cursor } } : {}),
        },
        orderBy: { id: "desc" },
        take: 26,
      });
      return {
        actions: rows.slice(0, 25),
        nextCursor: rows.length > 25 ? rows[24]!.id : undefined,
      };
    }),
  retry: t.procedure
    .input(z.object({ guildId: discordEventId, id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      await requireEconomyManager(ctx, input.guildId);
      return economyTransaction(ctx.prisma, async (tx) => {
        const action = await tx.recoveryAction.findFirst({
          where: { id: input.id, guildId: input.guildId },
        });
        if (
          !action ||
          !["ROLE_DELIVERY", "BAIL_ROLE", "JAIL_ROLE"].includes(action.kind) ||
          !["FAILED", "UNCERTAIN"].includes(action.status)
        )
          economyError(
            "Only failed or uncertain role actions can be retried safely."
          );
        await tx.recoveryAction.update({
          where: { id: input.id },
          data: {
            status: "PENDING",
            note: "Safe role retry requested by an administrator.",
          },
        });
        await recordDashboardActivity(tx, ctx.session, input.guildId, {
          kind: "RECOVERY_CHANGE",
          before: { id: input.id, status: action.status },
          after: { status: "PENDING" },
        });
        return { queued: true };
      });
    }),
  resolve: t.procedure
    .input(
      z.object({
        guildId: discordEventId,
        id: z.string(),
        note: z.string().trim().min(5).max(500),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await requireEconomyManager(ctx, input.guildId);
      return economyTransaction(ctx.prisma, async (tx) => {
        const action = await tx.recoveryAction.findFirst({
          where: { id: input.id, guildId: input.guildId },
        });
        if (!action) throw new TRPCError({ code: "NOT_FOUND", message: "This recovery action no longer exists or is not available here. Refresh the list." });
        if (["PENDING", "SENDING"].includes(action.status))
          economyError(
            "Wait for the current attempt before resolving this action."
          );
        await tx.recoveryAction.update({
          where: { id: input.id },
          data: { status: "RESOLVED", note: input.note },
        });
        await recordDashboardActivity(tx, ctx.session, input.guildId, {
          kind: "RECOVERY_CHANGE",
          before: { id: input.id, status: action.status },
          after: { status: "RESOLVED", note: input.note },
        });
        return { resolved: true };
      });
    }),
  correctBalance: t.procedure
    .input(
      z.object({
        guildId: discordEventId,
        userId: discordEventId,
        requestId: z.string().uuid(),
        amount: economyInteger.refine((value) => value !== 0),
        expectedBalance: economyInteger,
        reason: z.string().trim().min(5).max(500),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await requireEconomyManager(ctx, input.guildId);
      const actorId = sessionUser(ctx).discordId;
      const saved = await economyOperation(
        ctx.prisma,
        input.requestId,
        "manual_correction",
        input.userId,
        async (tx) => {
          const user = await tx.user.findUnique({
            where: { discordId: input.userId },
            select: { cash: true },
          });
          if (!user || user.cash !== input.expectedBalance)
            throw new TRPCError({
              code: "CONFLICT",
              message:
                "The balance changed. Review current history before submitting a correction.",
            });
          const balance = user.cash + input.amount;
          if (!economyInteger.safeParse(balance).success)
            economyError(
              "The resulting balance is outside the supported range."
            );
          await tx.user.update({
            where: { discordId: input.userId },
            data: { cash: balance },
          });
          await recordEconomyFlow(tx, input.guildId, "wallet_adjustment", {
            supply: input.amount,
          });
          await recordDashboardActivity(tx, ctx.session, input.guildId, {
            kind: "RECOVERY_CHANGE",
            before: { userId: input.userId, balance: user.cash },
            after: {
              balance,
              amount: input.amount,
              reason: input.reason,
              requestId: input.requestId,
            },
          });
          return {
            guildId: input.guildId,
            amount: input.amount,
            balance,
            reason: input.reason,
            actorId,
            expectedBalance: input.expectedBalance,
          };
        },
        { guildId: input.guildId, actorDiscordId: actorId }
      );
      if (
        saved.guildId !== input.guildId ||
        saved.amount !== input.amount ||
        saved.actorId !== actorId ||
        saved.reason !== input.reason ||
        saved.expectedBalance !== input.expectedBalance
      )
        throw new TRPCError({
          code: "CONFLICT",
          message: "Retry the original correction details.",
        });
      return saved;
    }),
  record: botProcedure
    .input(
      z.object({
        id: z.string().max(150),
        guildId: discordEventId,
        userDiscordId: discordEventId,
        kind: z.enum(["ROLE_DELIVERY", "BAIL_ROLE", "SNIPE", "STARBOARD"]),
        roleId: discordEventId.optional(),
        channelId: discordEventId.optional(),
        amount: economyInteger.nonnegative().default(0),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const existing = await ctx.prisma.recoveryAction.findUnique({
        where: { id: input.id },
      });
      if (
        existing &&
        (existing.guildId !== input.guildId ||
          existing.userDiscordId !== input.userDiscordId ||
          existing.kind !== input.kind ||
          existing.roleId !== (input.roleId ?? null) ||
          existing.amount !== input.amount)
      )
        throw new TRPCError({ code: "CONFLICT", message: "This request conflicts with an existing operation. Refresh to check its status before submitting again." });
      return existing ?? ctx.prisma.recoveryAction.create({ data: input });
    }),
  pending: botProcedure.query(({ ctx }) =>
    ctx.prisma.recoveryAction.findMany({
      where: {
        status: { in: ["PENDING", "SENDING"] },
        kind: { in: ["ROLE_DELIVERY", "BAIL_ROLE", "JAIL_ROLE"] },
      },
      orderBy: { updatedAt: "asc" },
      take: 20,
    })
  ),
  jailEligible: botProcedure.input(z.object({ id: z.string() })).query(async ({ ctx, input }) => {
    const action = await ctx.prisma.recoveryAction.findUnique({ where: { id: input.id } });
    if (!action || action.kind !== 'JAIL_ROLE' || !action.expiresAt || action.expiresAt.getTime() <= Date.now()) return false;
    const user = await ctx.prisma.user.findUnique({ where: { discordId: action.userDiscordId } });
    return Boolean(user && user.jailDurationSeconds &&
      Number(user.lastHeistAt) + user.jailDurationSeconds * 1000 === action.expiresAt.getTime());
  }),
  jailRoles: botProcedure.input(z.object({ guildId: discordEventId, roleIds: z.array(discordEventId).max(1000) })).query(async ({ ctx, input }) => {
    const rows = await ctx.prisma.recoveryAction.findMany({ where: { guildId: input.guildId, kind: 'JAIL_ROLE', roleId: { in: input.roleIds } },
      distinct: ['roleId'], select: { roleId: true }, take: 1000 });
    return rows.flatMap(row => row.roleId ? [row.roleId] : []);
  }),
  queueJailRelease: botProcedure.input(z.object({ guildId: discordEventId, userId: discordEventId,
    roleId: discordEventId, expectedReleaseAt: z.date() })).mutation(({ ctx, input }) => economyTransaction(ctx.prisma, async tx => {
    const user = await tx.user.findUnique({ where: { discordId: input.userId } });
    if (!user?.lastHeistAt || !Number.isInteger(user.jailDurationSeconds) || user.jailDurationSeconds! < 0)
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'A verified jail deadline is required.' });
    const deadline = user.lastHeistAt.getTime() + user.jailDurationSeconds! * 1000;
    // Recheck the snapshot that prompted expiry. A newer sentence must never be
    // released or charged just because a worker observed an earlier deadline.
    if (deadline !== input.expectedReleaseAt.getTime() || Date.now() <= deadline) return { queued: false };
    const id = `expiry:${input.guildId}:${input.userId}:${input.roleId}:${deadline}`;
    const previous = await tx.recoveryAction.findUnique({ where: { id } });
    if (previous?.status === 'RESOLVED') return { queued: false };
    if (!previous) await tx.recoveryAction.create({ data: { id, guildId: input.guildId,
      userDiscordId: input.userId, kind: 'BAIL_ROLE', roleId: input.roleId, expiresAt: new Date(deadline) } });
    else if (!['PENDING', 'SENDING'].includes(previous.status)) await tx.recoveryAction.update({ where: { id }, data: { status: 'PENDING', note: null } });
    return { queued: true };
  })),
  jailRoleRequired: botProcedure.input(z.object({ id: z.string() })).query(async ({ ctx, input }) => {
    const action = await ctx.prisma.recoveryAction.findUnique({ where: { id: input.id } });
    if (!action || !['JAIL_ROLE', 'BAIL_ROLE'].includes(action.kind) || !action.roleId) return false;
    const user = await ctx.prisma.user.findUnique({ where: { discordId: action.userDiscordId } });
    if (!user?.lastHeistAt || !user.jailDurationSeconds) return false;
    const deadline = Number(user.lastHeistAt) + user.jailDurationSeconds * 1000;
    if (!Number.isFinite(deadline) || deadline <= Date.now()) return false;
    // A superseding sentence may still require the role added by this attempt.
    const current = await ctx.prisma.recoveryAction.findMany({ where: {
      guildId: action.guildId, userDiscordId: action.userDiscordId, kind: 'JAIL_ROLE',
      expiresAt: new Date(deadline),
    }, select: { roleId: true } });
    if (current.length) return current.some(row => row.roleId === action.roleId);
    // Sentences created before durable jail delivery have no JAIL_ROLE row.
    const configured = await ctx.prisma.setting.findUnique({ where: { settingKey: 'roleIdInmate' } });
    return configured?.settingValue === action.roleId;
  }),
  expireAttempts: botProcedure.mutation(({ ctx }) =>
    ctx.prisma.recoveryAction.updateMany({
      where: {
        kind: { notIn: ["ROLE_DELIVERY", "BAIL_ROLE", "JAIL_ROLE"] },
        status: { in: ["PENDING", "SENDING"] },
        updatedAt: { lt: new Date(Date.now() - 120000) },
      },
      data: {
        status: "UNCERTAIN",
        note: "The original attempt did not confirm its result. Inspect Discord and coin history before making a correction.",
      },
    })
  ),
  progress: botProcedure
    .input(
      z.object({
        id: z.string(),
        status: z.enum(["SENDING", "DONE", "FAILED", "UNCERTAIN", "REFUNDED"]),
        messageId: discordEventId.optional(),
        note: z.string().max(500).nullable().optional(),
      })
    )
    .mutation(({ ctx, input }) => {
      const { id, ...data } = input;
      return ctx.prisma.recoveryAction.update({ where: { id }, data });
    }),
});
