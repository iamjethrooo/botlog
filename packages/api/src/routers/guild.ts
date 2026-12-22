import { boundedArray } from '../boundedArray';
import { botProcedure, t } from "../trpc";
import { z } from "zod";
import { ChannelType, type APIGuild, type APIRole, type RESTGetAPICurrentUserGuildsResult } from "discord-api-types/v10";
import { TRPCError } from "@trpc/server";
import { discordRequest } from "../discord";
import { managedGuilds, requireGuildManager } from "../guildAccess";
import { channelFeatureSettings, checkChannelFeatureHealth, fetchGuildChannels } from "../guildFeatureHealth";
import { economyInteger, economyTransaction, recordEconomyFlow } from "../economy";
import { dashboardSettingsTransaction, recordDashboardActivity } from '../dashboardActivity';

const snowflake = z.string().regex(/^\d{17,20}$/);
const welcomeSettings = {
  welcomeMessageEnabled: true,
  welcomeMessageChannel: true,
  welcomeMessage: true,
} as const;

async function welcomeChannels(guildId: string) {
  const channels = await fetchGuildChannels(guildId);
  return channels.flatMap(channel =>
    channel.type === ChannelType.GuildText || channel.type === ChannelType.GuildAnnouncement
      ? [{ id: channel.id, name: channel.name }]
      : []
  );
}

function withLegacyOwnerId<T extends { ownerDiscordId: string }>(guild: T) {
  return { ...guild, ownerId: guild.ownerDiscordId };
}

export const guildRouter = t.router({
  getRuntimeHealth: t.procedure.input(z.object({ guildId: snowflake })).query(async ({ ctx, input }) => {
    await requireGuildManager(ctx, input.guildId);
    const [database, bot] = await Promise.allSettled([
      ctx.prisma.$queryRaw`SELECT 1`,
      (async () => {
        const internal = process.env.API_INTERNAL_URL && new URL(process.env.API_INTERNAL_URL).hostname === 'dashboard';
        const response = await globalThis.fetch(internal ? 'http://bot:3002/health' : 'http://127.0.0.1:3002/health', {
          headers: { Authorization: `Bearer ${process.env.BOT_API_SECRET}` }, signal: AbortSignal.timeout(3000), redirect: 'error',
        });
        if (!response.ok) throw Error('Bot health check failed.');
        const data = await response.json() as { ready?: unknown; discord?: unknown; redis?: unknown; audio?: unknown };
        return { ready: data.ready === true, discord: data.discord === true, redis: data.redis === true, audio: data.audio === true };
      })(),
    ]);
    return { database: database.status === 'fulfilled',
      bot: bot.status === 'fulfilled' && bot.value.ready,
      discord: bot.status === 'fulfilled' && bot.value.discord,
      redis: bot.status === 'fulfilled' && bot.value.redis,
      audio: bot.status === 'fulfilled' && bot.value.audio };
  }),
  getChannelFeatureHealth: t.procedure
    .input(z.object({ guildId: snowflake }))
    .query(async ({ ctx, input: { guildId } }) => {
      await requireGuildManager(ctx, guildId);
      const settings = await ctx.prisma.guild.findUnique({
        where: { id: guildId }, select: channelFeatureSettings,
      });
      if (!settings) throw new TRPCError({ code: "NOT_FOUND", message: "Botlog could not find saved settings for this server. Ask an administrator to review its setup." });
      return checkChannelFeatureHealth(guildId, settings);
    }),
  getWelcomeSettings: t.procedure
    .input(z.object({ guildId: snowflake }))
    .query(async ({ ctx, input: { guildId } }) => {
      await requireGuildManager(ctx, guildId);
      const [settings, channels] = await Promise.all([
        ctx.prisma.guild.findUnique({ where: { id: guildId }, select: welcomeSettings }),
        welcomeChannels(guildId),
      ]);
      if (!settings) throw new TRPCError({ code: "NOT_FOUND", message: "Botlog could not find saved settings for this server. Ask an administrator to review its setup." });
      return { settings, channels };
    }),
  updateWelcomeSettings: t.procedure
    .input(z.object({
      guildId: snowflake,
      enabled: z.boolean(),
      channelId: snowflake.nullable(),
      message: z.string().trim().max(2000),
    }))
    .mutation(async ({ ctx, input: { guildId, enabled, channelId, message } }) => {
      await requireGuildManager(ctx, guildId);
      const channels = await welcomeChannels(guildId);
      if ((channelId && !channels.some(channel => channel.id === channelId)) ||
        (enabled && (!channelId || !message))) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Choose a server text channel and enter a welcome message." });
      }
      const settings = await dashboardSettingsTransaction(ctx.prisma, async tx => {
        const before = await tx.guild.findUnique({ where: { id: guildId }, select: welcomeSettings });
        if (!before) throw new TRPCError({ code: "NOT_FOUND", message: "This server settings no longer exists or is not available here. Refresh the list." });
        const saved = await tx.guild.update({
        where: { id: guildId },
        select: welcomeSettings,
        data: {
          welcomeMessageEnabled: enabled,
          welcomeMessageChannel: channelId,
          welcomeMessage: message || null,
        },
        });
        await recordDashboardActivity(tx, ctx.session, guildId, { kind: 'WELCOME_SETTINGS',
          before, after: saved });
        return saved;
      });
      return { settings, channels };
    }),
  getGuild: t.procedure
    .input(
      z.object({
        id: z.string(),
      })
    )
    .query(async ({ ctx, input }) => {
      const { id } = input;

      if (!ctx.botAuthenticated) await requireGuildManager(ctx, id);
      const guild = await ctx.prisma.guild.findUnique({
        where: {
          id,
        },
      });

      return { guild: guild && withLegacyOwnerId(guild) };
    }),
  getGuildFromAPI: t.procedure
    .input(
      z.object({
        guildId: z.string(),
      })
    )
    .query(async ({ ctx, input }) => {
      const token = process.env.DISCORD_BOT_TOKEN;
      const { guildId } = input;
      await requireGuildManager(ctx, guildId);

      const guild = await discordRequest<APIGuild>(`https://discord.com/api/v10/guilds/${guildId}`,
        { headers: { Authorization: `Bot ${token}` } }, "Fetching guild");
      return { guild };
    }),
  getGuildAndUser: t.procedure
    .input(
      z.object({
        id: z.string(),
      })
    )
    .query(async ({ ctx, input }) => {
      const { id } = input;

      await requireGuildManager(ctx, id);
      const guild = await ctx.prisma.guild.findUnique({
        where: {
          id,
        },
      });

      const user = await ctx.prisma.user.findUnique({
        where: {
          // @ts-ignore
          id: ctx.session?.user?.id,
        },
        select: { id: true, discordId: true, name: true, image: true },
      });

      return { guild: guild && withLegacyOwnerId(guild), user };
    }),
  create: botProcedure
    .input(
      z.object({
        id: z.string(),
        ownerId: z.string(),
        name: z.string(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, ownerId, name } = input;

      const guild = await ctx.prisma.guild.upsert({
        where: {
          id: id,
        },
        update: {},
        create: {
          id: id,
          ownerDiscordId: ownerId,
          volume: 100,
          name: name,
        },
      });

      return { guild: withLegacyOwnerId(guild) };
    }),
  createViaTwitchNotification: botProcedure
    .input(
      z.object({
        guildId: z.string(),
        userId: z.string(),
        ownerId: z.string(),
        name: z.string(),
        notifyList: boundedArray(z.string(), 100000),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { guildId, userId, ownerId, name, notifyList } = input;
      await ctx.prisma.guild.upsert({
        create: {
          id: guildId,
          notifyList: [userId],
          volume: 100,
          ownerDiscordId: ownerId,
          name: name,
        },
        select: { notifyList: true },
        update: {
          notifyList,
        },
        where: { id: guildId },
      });
    }),
  delete: botProcedure
    .input(
      z.object({
        id: z.string(),
      })
    )
    .mutation(async ({ ctx, input }) => economyTransaction(ctx.prisma, async tx => {
      const { id } = input;

      const guild = await tx.guild.delete({
        where: {
          id: id,
        },
      });
      await recordEconomyFlow(tx, id, "bank_closed", {
        supply: -guild.bank - guild.thievesBank,
        bank: -guild.bank,
      });

      return { guild: withLegacyOwnerId(guild) };
    })),
  getAllFromLocal: botProcedure
    .input(
      z.object({
        ownerId: z.string(),
      })
    )
    .query(async ({ ctx, input }) => {
      const { ownerId } = input;

      const guilds = await ctx.prisma.guild.findMany({
        where: {
          ownerDiscordId: ownerId,
        },
      });

      return { guilds: guilds.map(withLegacyOwnerId) };
    }),
  getAll: t.procedure.query(async ({ ctx }) => {
    const { guilds } = await managedGuilds(ctx);
    if (guilds.length === 0) return { apiGuilds: [], dbGuilds: [] };

    const token = process.env.DISCORD_TOKEN;
    if (!token) {
      throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "The Discord integration is not configured. Ask an administrator to check Botlog's service configuration." });
    }

    const remainingGuildIds = new Set(guilds.map(guild => guild.id));
    const pageSize = 200;
    const url = new URL("https://discord.com/api/v10/users/@me/guilds");
    url.searchParams.set("limit", String(pageSize));
    while (remainingGuildIds.size > 0) {
      const page = await discordRequest<RESTGetAPICurrentUserGuildsResult>(
        url.toString(),
        { headers: { Authorization: `Bot ${token}` } },
        "Fetching the bot's servers",
      );
      for (const guild of page) remainingGuildIds.delete(guild.id);
      if (page.length < pageSize) break;
      url.searchParams.set("after", page[page.length - 1]!.id);
    }

    const apiGuilds = guilds.filter(guild => !remainingGuildIds.has(guild.id));
    if (apiGuilds.length === 0) return { apiGuilds, dbGuilds: [] };

    const dbGuilds = await ctx.prisma.guild.findMany({
      where: {
        id: { in: apiGuilds.map(guild => guild.id) },
      },
      select: { id: true },
    });
    return { apiGuilds, dbGuilds };
  }),
  getRecentActivity: t.procedure
    .input(z.object({ guildId: z.string().regex(/^\d{17,20}$/),
      cursor: z.object({ at: z.date(), id: z.number().int().positive() }).optional(),
      kind: z.enum(['COMMAND_TOGGLE', 'COMMAND_PERMISSIONS', 'VOICE_HUB', 'WELCOME_SETTINGS', 'ECONOMY_SETTINGS', 'ITEM_CHANGE', 'GIVEAWAY_CHANGE', 'SCHEDULE_CHANGE', 'RECOVERY_CHANGE', 'COMMUNITY_CHANGE', 'OPERATOR_SETTINGS']).optional(),
      search: z.string().trim().max(100).optional() }))
    .query(async ({ ctx, input }) => {
      const { guildId, cursor, kind, search } = input;
      await requireGuildManager(ctx, guildId);
      await discordRequest<APIGuild>(
        `https://discord.com/api/v10/guilds/${guildId}`,
        { headers: { Authorization: `Bot ${process.env.DISCORD_TOKEN}` } },
        "Checking bot server membership"
      );
      return ctx.prisma.dashboardActivity.findMany({
        where: { guildId, ...(kind ? { kind } : {}),
          ...((cursor || search) ? { AND: [
            ...(cursor ? [{ OR: [{ createdAt: { lt: cursor.at } }, { createdAt: cursor.at, id: { lt: cursor.id } }] }] : []),
            ...(search ? [{ OR: [{ actorName: { contains: search, mode: 'insensitive' as const } }, { actorDiscordId: { contains: search } }] }] : []),
          ] } : {}) },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 25,
      });
    }),
  getAllFromDiscordAPI: t.procedure.query(async ({ ctx }) => {
    if (!ctx.session) {
      throw new TRPCError({
        message: "Your session is missing or has expired. Sign in with Discord again.",
        code: "UNAUTHORIZED",
      });
    }

    const account = await ctx.prisma.account.findFirst({
      where: {
        // @ts-ignore
        userId: ctx.session?.user?.id,
      },
      select: {
        access_token: true,
        providerAccountId: true,
        user: {
          select: {
            discordId: true,
          },
        },
      },
    });

    if (!account || !account.access_token) {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "Botlog could not find your linked account. Sign in with Discord again; contact an administrator if it continues.",
      });
    }

    const userGuilds = await discordRequest<APIGuild[]>("https://discord.com/api/v10/users/@me/guilds",
      { headers: { Authorization: `Bearer ${account.access_token}` } }, "Fetching your guilds");

    return { guilds: userGuilds, discordId: account.user.discordId };
  }),
  updateTwitchNotifications: t.procedure
    .input(
      z.object({
        guildId: z.string(),
        notifyList: boundedArray(z.string(), 100000),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { guildId, notifyList } = input;

      if (!ctx.botAuthenticated) await requireGuildManager(ctx, guildId);
      await ctx.prisma.guild.update({
        where: { id: guildId },
        data: { notifyList },
      });
    }),
  updateVolume: t.procedure
    .input(
      z.object({
        guildId: z.string(),
        volume: z.number(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { guildId, volume } = input;

      if (!ctx.botAuthenticated) await requireGuildManager(ctx, guildId);
      await ctx.prisma.guild.update({
        where: { id: guildId },
        data: { volume },
      });
    }),
  getRoles: t.procedure
    .input(
      z.object({
        guildId: z.string(),
      })
    )
    .query(async ({ ctx, input }) => {
      const { guildId } = input;
      const token = process.env.DISCORD_TOKEN;

      if (!ctx.botAuthenticated) await requireGuildManager(ctx, guildId);

      const roles = await discordRequest<APIRole[]>(`https://discord.com/api/v10/guilds/${guildId}/roles`,
        { headers: { Authorization: `Bot ${token}` } }, "Fetching guild roles");

      return { roles };
    }),
  addToBank: botProcedure
    .input(
      z.object({
        id: z.string(),
        amount: economyInteger,
      })
    )
    .mutation(async ({ ctx, input }) => economyTransaction(ctx.prisma, async tx => {
      const { id, amount } = input;

      const guildMoney = await tx.guild.update({
        where: {
          id: id,
        },
        data: { bank: { increment: amount } },
      });
      await recordEconomyFlow(tx, id, "bank_adjustment", { supply: amount, bank: amount });

      return { guildMoney: withLegacyOwnerId(guildMoney) };
    })),
  subtractFromBank: botProcedure
    .input(
      z.object({
        id: z.string(),
        amount: economyInteger,
      })
    )
    .mutation(async ({ ctx, input }) => economyTransaction(ctx.prisma, async tx => {
      const { id, amount } = input;

      const guildMoney = await tx.guild.update({
        where: {
          id: id,
        },
        data: { bank: { decrement: amount } },
      });
      await recordEconomyFlow(tx, id, "bank_adjustment", { supply: -amount, bank: -amount });

      return { guildMoney: withLegacyOwnerId(guildMoney) };
    })),
  setBankBalance: botProcedure
    .input(
      z.object({
        id: z.string(),
        amount: economyInteger,
      })
    )
    .mutation(async ({ ctx, input }) => economyTransaction(ctx.prisma, async tx => {
      const { id, amount } = input;

      const previous = await tx.guild.findUnique({ where: { id }, select: { bank: true } });
      const guildMoney = await tx.guild.update({
        where: {
          id: id,
        },
        data: { bank: amount },
      });
      if (previous) {
        const delta = amount - previous.bank;
        await recordEconomyFlow(tx, id, "bank_adjustment", { supply: delta, bank: delta });
      }

      return { guildMoney: withLegacyOwnerId(guildMoney) };
    })),
  addToThievesBank: botProcedure
    .input(
      z.object({
        id: z.string(),
        amount: economyInteger,
      })
    )
    .mutation(async ({ ctx, input }) => economyTransaction(ctx.prisma, async tx => {
      const { id, amount } = input;

      const guildMoney = await tx.guild.update({
        where: {
          id: id,
        },
        data: { thievesBank: { increment: amount } },
      });
      await recordEconomyFlow(tx, id, "thieves_bank_adjustment", { supply: amount });

      return { guildMoney: withLegacyOwnerId(guildMoney) };
    })),
});
