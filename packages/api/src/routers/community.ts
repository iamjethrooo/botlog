import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { t } from "../trpc";
import { requireCommunityMember } from "../memberAccess";
import { requireEconomyManager } from "../guildAccess";
import {
  discordEventId,
  economyInteger,
  economyOperation,
  economyTransaction,
  recordEconomyFlow,
  economyError,
} from "../economy";
import { recordDashboardActivity } from "../dashboardActivity";
import { timestampCursor, timestampBoundary, encodeTimestampCursor } from '../pagination';

export const communityRouter = t.router({
  listGoals: t.procedure
    .input(z.object({
      guildId: discordEventId.optional(),
      view: z.enum(["active", "history"]).default("active"),
      cursor: timestampCursor.optional(),
    }))
    .query(async ({ ctx, input }) => {
      let guildId: string;
      if (input.guildId) {
        await requireEconomyManager(ctx, input.guildId);
        guildId = input.guildId;
      } else {
        ({ guildId } = await requireCommunityMember(ctx));
      }
      const goals = await ctx.prisma.communityGoal.findMany({
        where: {
          guildId,
          ...(input.view === "active"
            ? { enabled: true, achievedAt: null }
            : { OR: [{ enabled: false }, { achievedAt: { not: null } }] }),
          ...(input.cursor ? { AND: [timestampBoundary(input.cursor, 'createdAt')] } : {}),
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 26,
      });
      return {
        goals: goals.slice(0, 25),
        nextCursor: goals.length > 25 ? encodeTimestampCursor(goals[24]!, goals[24]!.createdAt) : undefined,
      };
    }),
  policy: t.procedure
    .input(z.object({ guildId: discordEventId }))
    .query(async ({ ctx, input }) => {
      await requireEconomyManager(ctx, input.guildId);
      return (
        (await ctx.prisma.economyPolicy.findUnique({
          where: { guildId: input.guildId },
        })) ?? {
          guildId: input.guildId,
          streakEnabled: false,
          streakBonus: 0,
          streakLimit: 7,
          dailyRewardCap: 2147483647,
        }
      );
    }),
  savePolicy: t.procedure
    .input(
      z.object({
        guildId: discordEventId,
        streakEnabled: z.boolean(),
        streakBonus: economyInteger.nonnegative(),
        streakLimit: z.number().int().min(1).max(365),
        dailyRewardCap: economyInteger.positive(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await requireEconomyManager(ctx, input.guildId);
      return economyTransaction(ctx.prisma, async (tx) => {
        const base = await tx.setting.findUnique({
          where: { settingKey: "dailyReward" },
        });
        if (Number(base?.settingValue ?? 0) > input.dailyRewardCap)
          economyError("The cap must cover the base daily reward.");
        const before = await tx.economyPolicy.findUnique({
          where: { guildId: input.guildId },
        });
        const saved = await tx.economyPolicy.upsert({
          where: { guildId: input.guildId },
          create: input,
          update: input,
        });
        await recordDashboardActivity(tx, ctx.session, input.guildId, {
          kind: "ECONOMY_SETTINGS",
          before: before ? { ...before } : {},
          after: { ...saved },
        });
        return saved;
      });
    }),
  goals: t.procedure.query(async ({ ctx }) => {
    const { guildId } = await requireCommunityMember(ctx);
    return ctx.prisma.communityGoal.findMany({
      where: { guildId },
      orderBy: { createdAt: "desc" },
      take: 50,
    });
  }),
  managedGoals: t.procedure
    .input(z.object({ guildId: discordEventId }))
    .query(async ({ ctx, input }) => {
      await requireEconomyManager(ctx, input.guildId);
      return ctx.prisma.communityGoal.findMany({
        where: { guildId: input.guildId },
        orderBy: { createdAt: "desc" },
        take: 50,
      });
    }),
  createGoal: t.procedure
    .input(
      z.object({
        guildId: discordEventId,
        requestId: z.string().uuid(),
        title: z.string().trim().min(1).max(100),
        description: z.string().max(1000),
        target: economyInteger.positive(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await requireEconomyManager(ctx, input.guildId);
      return economyTransaction(ctx.prisma, async (tx) => {
        const previous = await tx.communityGoal.findUnique({
          where: { id: input.requestId },
        });
        if (previous) {
          if (
            previous.guildId !== input.guildId ||
            previous.title !== input.title ||
            previous.description !== input.description ||
            previous.target !== input.target
          )
            throw new TRPCError({
              code: "CONFLICT",
              message: "Retry the original goal details.",
            });
          return previous;
        }
        if (
          (await tx.communityGoal.count({
            where: { guildId: input.guildId, enabled: true, achievedAt: null },
          })) >= 20
        )
          economyError("Keep at most 20 active goals.");
        const { requestId, ...data } = input;
        const goal = await tx.communityGoal.create({
          data: { id: requestId, ...data },
        });
        await recordDashboardActivity(tx, ctx.session, input.guildId, {
          kind: "COMMUNITY_CHANGE",
          before: {},
          after: { id: goal.id, title: goal.title, target: goal.target },
        });
        return goal;
      });
    }),
  setGoalEnabled: t.procedure
    .input(
      z.object({
        guildId: discordEventId,
        id: z.string(),
        enabled: z.boolean(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await requireEconomyManager(ctx, input.guildId);
      return economyTransaction(ctx.prisma, async (tx) => {
        const before = await tx.communityGoal.findFirst({
          where: { id: input.id, guildId: input.guildId },
        });
        if (!before) throw new TRPCError({ code: "NOT_FOUND", message: "This goal no longer exists or is not available here. Refresh the list." });
        await tx.communityGoal.update({
          where: { id: input.id },
          data: { enabled: input.enabled },
        });
        await recordDashboardActivity(tx, ctx.session, input.guildId, {
          kind: "COMMUNITY_CHANGE",
          before: { id: input.id, enabled: before.enabled },
          after: { enabled: input.enabled },
        });
        return { saved: true };
      });
    }),
  contribute: t.procedure
    .input(
      z.object({
        id: z.string(),
        requestId: z.string().uuid(),
        amount: economyInteger.positive(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { userId, guildId } = await requireCommunityMember(ctx);
      const saved = await economyOperation(
        ctx.prisma,
        input.requestId,
        "community_contribution",
        userId,
        async (tx) => {
          const goal = await tx.communityGoal.findFirst({
            where: { id: input.id, guildId, enabled: true },
          });
          if (!goal || goal.achievedAt)
            economyError("This goal is no longer accepting contributions. Refresh to check whether it was completed or disabled.");
          if (input.amount > goal.target - goal.contributed)
            economyError(
              "Contribute at most " +
                (goal.target - goal.contributed) +
                " coins."
            );
          const paid = await tx.user.updateMany({
            where: { discordId: userId, cash: { gte: input.amount } },
            data: { cash: { decrement: input.amount } },
          });
          if (!paid.count) economyError("You do not have enough coins.");
          await tx.guild.update({
            where: { id: guildId },
            data: { bank: { increment: input.amount } },
          });
          await tx.communityGoal.update({
            where: { id: input.id },
            data: {
              contributed: { increment: input.amount },
              ...(goal.contributed + input.amount === goal.target
                ? { achievedAt: new Date() }
                : {}),
            },
          });
          await recordEconomyFlow(tx, guildId, "community_contribution", {
            bank: input.amount,
          });
          return { goalId: input.id, amount: input.amount };
        },
        { guildId, actorDiscordId: userId }
      );
      if (saved.goalId !== input.id || saved.amount !== input.amount)
        throw new TRPCError({
          code: "CONFLICT",
          message: "This contribution request already has different details.",
        });
      return saved;
    }),
});
