import { t } from "../trpc";
import { z } from "zod";
import { type RESTGetAPIGuildChannelsResult, APIGuildTextChannel, ChannelType } from "discord-api-types/v10";
import { discordRequest } from '../discord';
import { requireGuildManager } from "../guildAccess";

export const channelRouter = t.router({
  getAll: t.procedure
    .input(
      z.object({
        guildId: z.string(),
      })
    )
    .query(async ({ ctx, input }) => {
      const { guildId } = input;

      if (!ctx.botAuthenticated) await requireGuildManager(ctx, guildId);
      const token = process.env.DISCORD_TOKEN;

      // call the discord api with the token and the guildId and get all the guild's text channels
      const responseChannels = await discordRequest<RESTGetAPIGuildChannelsResult>(
        `https://discord.com/api/v10/guilds/${guildId}/channels`,
        {
          headers: {
            Authorization: `Bot ${token}`,
          },
        }, 'Fetching guild channels'
      );

      const channels: APIGuildTextChannel<ChannelType.GuildText>[] = responseChannels.filter(
        //(channel) => channel.type === 0
        (channel): channel is APIGuildTextChannel<ChannelType.GuildText> => {
          return channel.type === ChannelType.GuildText;
        }
      );
      return { channels };
    }),
});
