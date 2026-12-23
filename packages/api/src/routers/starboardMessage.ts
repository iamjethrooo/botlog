import { botProcedure, t } from "../trpc";
import { z } from "zod";
import { discordEventId, economyTransaction, recordEconomyFlow } from "../economy";

export const starboardMessageRouter = t.router({
  award: botProcedure
    .input(z.object({ messageId: discordEventId, channelId: discordEventId, userId: discordEventId, guildId: discordEventId.optional() }))
    .mutation(async ({ ctx, input: { messageId, channelId, userId, guildId } }) => economyTransaction(ctx.prisma, async tx => {
      if (await tx.starboardMessage.findUnique({ where: { messageId } })) return { status: "recorded" } as const;
      const credited = await tx.user.updateMany({
        where: { discordId: userId },
        data: { cash: { increment: 200 } },
      });
      if (!credited.count) return { status: "missing" } as const;
      await tx.starboardMessage.create({ data: { messageId, channelId } });
      await recordEconomyFlow(tx, guildId, "starboard_reward", { supply: 200 });
      return { status: "awarded" } as const;
    }, { kind: 'starboard_reward', guildId, eventId: messageId })),
  getAll: botProcedure.query(async ({ ctx }) => {
    const all = await ctx.prisma.starboardMessage.findMany();

    return { all };
  }),
  getByMessageId: botProcedure
    .input(
      z.object({
        messageId: z.string(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { messageId } = input;

      const message = await ctx.prisma.starboardMessage.findMany({
        where: {
          messageId,
        },
      });

      return { message };
    }),
  create: botProcedure
    .input(
      z.object({
        messageId: z.string(),
        channelId: z.string(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { messageId, channelId } = input;

      const starboardMessage = await ctx.prisma.starboardMessage.create({
        data: {
          messageId,
          channelId,
        },
      });

      return { starboardMessage };
    }),
  delete: botProcedure
    .input(
      z.object({
        messageId: z.string(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { messageId } = input;

      const starboardMessage = await ctx.prisma.starboardMessage.delete({
        where: {
          messageId,
        },
      });

      return { starboardMessage };
    }),
});
