import { t } from "../trpc";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import type { APIGuildChannel } from "discord-api-types/v10";
import { discordRequest } from "../discord";
import { requireGuildManager } from "../guildAccess";

const api = "https://discord.com/api/v10";

async function deleteChannel(id: string, token: string) {
  try {
    await discordRequest<void>(`${api}/channels/${id}`,
      { method: "DELETE", headers: { Authorization: `Bot ${token}` } }, "Deleting hub channel");
  } catch (error) {
    // A retry may encounter a channel removed by an earlier partial attempt.
    if (!(error instanceof TRPCError && error.code === "NOT_FOUND")) throw error;
  }
}

export const hubRouter = t.router({
  create: t.procedure
    .input(
      z.object({
        guildId: z.string(),
        name: z.string(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { guildId, name } = input;
      await requireGuildManager(ctx, guildId);
      const token = process.env.DISCORD_TOKEN;

      const guild = await ctx.prisma.guild.findUnique({ where: { id: guildId }, select: { hub: true, hubChannel: true } });
      if (!guild) throw new TRPCError({ code: "NOT_FOUND", message: "Guild not found" });
      if (guild.hub || guild.hubChannel) throw new TRPCError({
        code: "CONFLICT", message: "A hub already exists or needs recovery; inspect its channels before creating another",
      });
      const headers = { Authorization: `Bot ${token}`, "Content-Type": "application/json" };
      const parent = await discordRequest<APIGuildChannel<any>>(`${api}/guilds/${guildId}/channels`,
        { method: "POST", headers, body: JSON.stringify({ name, type: 4 }) }, "Creating hub category");

      let hubChannel: APIGuildChannel<any> | undefined;
      try {
        hubChannel = await discordRequest<APIGuildChannel<any>>(`${api}/guilds/${guildId}/channels`,
          { method: "POST", headers, body: JSON.stringify({ name: "Join To Create", type: 2, parent_id: parent.id }) },
          "Creating hub voice channel");
        const updatedGuild = await ctx.prisma.guild.update({
          where: { id: guildId }, data: { hub: parent.id, hubChannel: hubChannel.id },
        });
        return { guild: updatedGuild };
      } catch (error) {
        try {
          if (hubChannel) await deleteChannel(hubChannel.id, token as string);
          await deleteChannel(parent.id, token as string);
        } catch {
          throw new TRPCError({ code: "INTERNAL_SERVER_ERROR",
            message: `Hub creation failed; inspect and remove Discord channel ${hubChannel?.id ?? parent.id} and category ${parent.id} before retrying` });
        }
        throw error;
      }
    }),
  delete: t.procedure
    .input(
      z.object({
        guildId: z.string(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { guildId } = input;

      await requireGuildManager(ctx, guildId);
      const token = process.env.DISCORD_TOKEN;

      const guild = await ctx.prisma.guild.findUnique({
        where: {
          id: guildId,
        },
        select: {
          hub: true,
          hubChannel: true,
        },
      });

      if (!guild) {
        throw new TRPCError({
          message: "Guild not found",
          code: "NOT_FOUND",
        });
      }

      if (!guild.hub && !guild.hubChannel) return;
      if (guild.hubChannel) await deleteChannel(guild.hubChannel, token as string);
      if (guild.hub) await deleteChannel(guild.hub, token as string);
      await ctx.prisma.guild.update({ where: { id: guildId }, data: { hub: null, hubChannel: null } });
    }),
  getTempChannel: t.procedure
    .input(
      z.object({
        guildId: z.string(),
        ownerId: z.string(),
      })
    )
    .query(async ({ ctx, input }) => {
      const { guildId, ownerId } = input;

      const tempChannel = await ctx.prisma.tempChannel.findFirst({
        where: {
          guildId,
          ownerId,
        },
      });

      return { tempChannel };
    }),
  createTempChannel: t.procedure
    .input(
      z.object({
        guildId: z.string(),
        ownerId: z.string(),
        channelId: z.string(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { guildId, ownerId, channelId } = input;

      const tempChannel = await ctx.prisma.tempChannel.create({
        data: {
          guildId,
          ownerId,
          id: channelId,
        },
      });

      return { tempChannel };
    }),
  deleteTempChannel: t.procedure
    .input(
      z.object({
        channelId: z.string(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { channelId } = input;

      const tempChannel = await ctx.prisma.tempChannel.delete({
        where: {
          id: channelId,
        },
      });

      return { tempChannel };
    }),
});
