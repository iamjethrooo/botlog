import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { t, botProcedure } from "../trpc";
import { discordEventId, economyTransaction } from "../economy";
import { requireEconomyManager } from "../guildAccess";
import { recordDashboardActivity } from "../dashboardActivity";
import { fetchGuildChannels } from "../guildFeatureHealth";

export const operationsRouter = t.router({
  workerProbe: botProcedure.query(async ({ ctx }) => {
    const guildId = process.env.GUILD_ID;
    if (!guildId) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR' });
    const [workers, overdue] = await Promise.all([
      ctx.prisma.workerRun.findMany({ where: { guildId } }),
      ctx.prisma.scheduledDelivery.findFirst({ where: { status: { in: ['PENDING','SENDING'] },
        occurrenceAt: { lt: new Date(Date.now() - 300000) }, schedule: { OR: [{ guildId }, { guildId: null, kind: 'REMINDER' }] } }, select: { id: true } }),
    ]);
    return { healthy: ['schedules','giveaways','recovery','rooms','color_roles'].every(name =>
      workers.some(worker => worker.name === name && worker.succeededAt && Date.now() - worker.succeededAt.getTime() <= 120000)) && !overdue };
  }),
  heartbeat: botProcedure.input(z.object({ guildId: discordEventId,
    name: z.enum(['schedules','giveaways','recovery','rooms','color_roles']), phase: z.enum(['start','success','failure']) }))
    .mutation(({ ctx, input }) => {
      const data = input.phase === 'start' ? { running: true, startedAt: new Date() }
        : input.phase === 'success' ? { running: false, succeededAt: new Date() } : { running: false, failedAt: new Date() };
      return ctx.prisma.workerRun.upsert({ where: { guildId_name: { guildId: input.guildId, name: input.name } },
        create: { guildId: input.guildId, name: input.name, ...data }, update: data });
    }),
  queueHealth: t.procedure.input(z.object({ guildId: discordEventId })).query(async ({ ctx, input }) => {
    await requireEconomyManager(ctx, input.guildId);
    const scheduleScope = { schedule: { OR: [{ guildId: input.guildId }, { guildId: null, kind: 'REMINDER' }] } };
    const [workers, pending, uncertain, oldest, roles, giveaways, archivalCandidates] = await Promise.all([
      ctx.prisma.workerRun.findMany({ where: { guildId: input.guildId }, orderBy: { name: 'asc' } }),
      ctx.prisma.scheduledDelivery.count({ where: { ...scheduleScope, status: { in: ['PENDING','SENDING'] } } }),
      ctx.prisma.scheduledDelivery.count({ where: { ...scheduleScope, status: 'UNCERTAIN' } }),
      ctx.prisma.scheduledDelivery.findFirst({ where: { ...scheduleScope, status: { in: ['PENDING','SENDING'] } }, orderBy: { occurrenceAt: 'asc' }, select: { occurrenceAt: true } }),
      ctx.prisma.recoveryAction.count({ where: { guildId: input.guildId, status: { notIn: ['DONE','RESOLVED','REFUNDED'] } } }),
      ctx.prisma.giveawayRequest.count({ where: { guildId: input.guildId, status: { notIn: ['DONE','RESOLVED'] } } }),
      ctx.prisma.scheduledDelivery.count({ where: { ...scheduleScope, status: { in: ['SENT','CANCELLED','RESOLVED'] },
        updatedAt: { lt: new Date(Date.now() - 365 * 86400000) } } }),
    ]);
    return { workers, pending, uncertain, oldestAt: oldest?.occurrenceAt ?? null, roles, giveaways, archivalCandidates, asOf: new Date() };
  }),
  settings: t.procedure
    .input(z.object({ guildId: discordEventId }))
    .query(async ({ ctx, input }) => {
      await requireEconomyManager(ctx, input.guildId);
      return (
        (await ctx.prisma.operatorSettings.findUnique({
          where: { guildId: input.guildId },
        })) ?? {
          guildId: input.guildId,
          alertsEnabled: false,
          alertChannelId: null,
        }
      );
    }),
  saveSettings: t.procedure
    .input(
      z.object({
        guildId: discordEventId,
        alertsEnabled: z.boolean(),
        alertChannelId: discordEventId.nullable(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await requireEconomyManager(ctx, input.guildId);
      if (input.alertsEnabled && !input.alertChannelId)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Choose an operator text channel.",
        });
      if (
        input.alertChannelId &&
        !(await fetchGuildChannels(input.guildId)).some(
          (channel) =>
            channel.id === input.alertChannelId && [0, 5].includes(channel.type)
        )
      )
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Choose a text channel in this server.",
        });
      return economyTransaction(ctx.prisma, async (tx) => {
        const before = await tx.operatorSettings.findUnique({
          where: { guildId: input.guildId },
        });
        const saved = await tx.operatorSettings.upsert({
          where: { guildId: input.guildId },
          create: input,
          update: input,
        });
        await recordDashboardActivity(tx, ctx.session, input.guildId, {
          kind: "OPERATOR_SETTINGS",
          before: before ? { ...before } : {},
          after: { ...saved },
        });
        return saved;
      });
    }),
  botSettings: botProcedure
    .input(z.object({ guildId: discordEventId }))
    .query(({ ctx, input }) =>
      ctx.prisma.operatorSettings.findUnique({
        where: { guildId: input.guildId },
      })
    ),
  databaseProbe: botProcedure.query(async ({ ctx }) => {
    await ctx.prisma.$queryRaw`SELECT 1`;
    return { database: true };
  }),
});
