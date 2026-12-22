import { z } from "zod";
import { TRPCError } from "@trpc/server";
import {
  ChannelType,
  PermissionFlagsBits,
  type APIGuild,
  type APIGuildMember,
  type APIChannel,
} from "discord-api-types/v10";
import { t } from "../trpc";
import { requireEconomyManager } from "../guildAccess";
import { discordRequest } from "../discord";
import { botPermissions } from "../guildFeatureHealth";
import { economyInteger, economyTransaction } from "../economy";
import { recordDashboardActivity } from "../dashboardActivity";

const keys = [
  "startingCash",
  "minCashPerChat",
  "maxCashPerChat",
  "interval",
  "roleIdInmate",
  "starboardChannelId",
] as const;

export const setupRouter = t.router({
  checklist: t.procedure
    .input(z.object({ guildId: z.string() }))
    .query(async ({ ctx, input }) => {
      await requireEconomyManager(ctx, input.guildId);
      const headers = { Authorization: `Bot ${process.env.DISCORD_TOKEN}` };
      const [guild, bot, channels, settings, saved] = await Promise.all([
        discordRequest<APIGuild>(
          `https://discord.com/api/v10/guilds/${input.guildId}`,
          { headers },
          "Checking server"
        ),
        discordRequest<APIGuildMember>(
          `https://discord.com/api/v10/guilds/${input.guildId}/members/${process.env.DISCORD_CLIENT_ID}`,
          { headers },
          "Checking bot role"
        ),
        discordRequest<APIChannel[]>(
          `https://discord.com/api/v10/guilds/${input.guildId}/channels`,
          { headers },
          "Checking channels"
        ),
        ctx.prisma.setting.findMany({
          select: { settingKey: true, settingValue: true },
        }),
        ctx.prisma.guild.findUnique({
          where: { id: input.guildId },
          select: {
            hub: true,
            hubChannel: true,
            welcomeMessageEnabled: true,
            welcomeMessageChannel: true,
          },
        }),
      ]);
      const values = Object.fromEntries(
        settings.map((row) => [row.settingKey, row.settingValue])
      );
      const permissions = botPermissions(
        guild,
        bot,
        process.env.DISCORD_CLIENT_ID!
      );
      const rows: {
        name: string;
        ready: boolean;
        detail: string;
        href?: string;
      }[] = [];
      rows.push({
        name: "Server settings",
        ready: Boolean(saved),
        detail: saved
          ? "Server settings exist."
          : "Allow the bot to initialize this server.",
      });
      rows.push({
        name: "Internal API secret",
        ready: Boolean(
          process.env.BOT_API_SECRET && process.env.BOT_API_SECRET.length >= 32
        ),
        detail:
          "Use the same private secret in both services. The value is never shown.",
      });
      for (const [key, label, required] of [
        ["starboardChannelId", "Starboard channel", true],
      ] as const) {
        const channel = channels.find((channel) => channel.id === values[key]);
        const missing = permissions(channel, {
          "View Channel": PermissionFlagsBits.ViewChannel,
          "Send Messages": PermissionFlagsBits.SendMessages,
          "Embed Links": PermissionFlagsBits.EmbedLinks,
        });
        const exists =
          channel?.type === ChannelType.GuildText ||
          channel?.type === ChannelType.GuildAnnouncement;
        rows.push({
          name: label,
          ready: (!required && !values[key]) || (exists && !missing.length),
          detail: !values[key]
            ? required
              ? "Set " + key + " through the bot settings command."
              : "Optional: no dedicated channel configured."
            : !exists
            ? "The saved channel is missing or has the wrong type."
            : missing.length
            ? "Grant: " + missing.join(", ")
            : "Channel and sending permissions are ready.",
        });
      }
      for (const key of ["roleIdInmate"]) {
        const role = guild.roles.find((role) => role.id === values[key]);
        const botPositions = guild.roles
          .filter((role) => bot.roles.includes(role.id))
          .map((role) => role.position);
        const editable =
          role &&
          role.id !== input.guildId &&
          !role.managed &&
          role.position < Math.max(0, ...botPositions);
        const missing = permissions(undefined, {
          "Manage Roles": PermissionFlagsBits.ManageRoles,
        });
        rows.push({
          name: key === "roleIdInmate" ? "Inmate role" : "Moderator role",
          ready: Boolean(editable && !missing.length),
          detail: !role
            ? "Set " + key + " to an existing server role."
            : !editable
            ? "Move the bot role above this role in Discord."
            : missing.length
            ? "Grant Manage Roles to the bot."
            : "Role and bot hierarchy are ready.",
        });
      }
      for (const key of [
        "startingCash",
        "minCashPerChat",
        "maxCashPerChat",
        "interval",
      ])
        rows.push({
          name: key,
          ready:
            values[key] !== undefined &&
            Number.isInteger(Number(values[key])) &&
            Number(values[key]) >= (key === "interval" ? 1 : 0) &&
            Number(values[key]) <= (key === "interval" ? 86400 : 2147483647),
          detail:
            key === "interval"
              ? "Set 1 to 86,400 seconds using the form below."
              : "Set a nonnegative whole number using the form below.",
        });
      rows.push({
        name: "Chat reward range",
        ready: Number(values.maxCashPerChat) >= Number(values.minCashPerChat),
        detail:
          "The maximum reward must cover the minimum. Edit both using the form below.",
      });
      rows.push({
        name: "Temporary voice rooms",
        ready: Boolean(saved?.hub && saved.hubChannel),
        detail: "Configure and check the hub on Temporary Voice.",
        href: "temporary_channels",
      });
      rows.push({
        name: "Welcome messages",
        ready: Boolean(
          saved?.welcomeMessageEnabled && saved.welcomeMessageChannel
        ),
        detail:
          "Optional: configure a destination and greeting on Welcome Messages.",
        href: "welcome_messages",
      });
      return {
        checks: rows,
        settings: Object.fromEntries(
          keys.map((key) => [key, values[key] ?? ""])
        ),
      };
    }),
  save: t.procedure
    .input(
      z.object({
        guildId: z.string(),
        startingCash: economyInteger.nonnegative(),
        minCashPerChat: economyInteger.nonnegative(),
        maxCashPerChat: economyInteger.nonnegative(),
        interval: z.number().int().min(1).max(86400),
        roleIdInmate: z.string().regex(/^\d{17,20}$/),
        starboardChannelId: z.string().regex(/^\d{17,20}$/),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await requireEconomyManager(ctx, input.guildId);
      if (input.maxCashPerChat < input.minCashPerChat)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "The maximum chat reward must cover the minimum.",
        });
      const headers = { Authorization: `Bot ${process.env.DISCORD_TOKEN}` };
      const [guild, channels] = await Promise.all([
        discordRequest<APIGuild>(
          `https://discord.com/api/v10/guilds/${input.guildId}`,
          { headers },
          "Checking selected role"
        ),
        discordRequest<APIChannel[]>(
          `https://discord.com/api/v10/guilds/${input.guildId}/channels`,
          { headers },
          "Checking selected channel"
        ),
      ]);
      if (
        !guild.roles.some(
          (role) =>
            role.id === input.roleIdInmate &&
            !role.managed &&
            role.id !== guild.id
        ) ||
        !channels.some(
          (channel) =>
            channel.id === input.starboardChannelId &&
            [0, 5].includes(channel.type)
        )
      )
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Choose an existing member role and text channel in this server.",
        });
      return economyTransaction(ctx.prisma, async (tx) => {
        const before = await tx.setting.findMany({
          where: { settingKey: { in: [...keys] } },
          select: { settingKey: true, settingValue: true },
        });
        for (const key of keys)
          await tx.setting.upsert({
            where: { settingKey: key },
            create: {
              guildId: input.guildId,
              settingKey: key,
              settingValue: String(input[key]),
            },
            update: { settingValue: String(input[key]) },
          });
        const { guildId, ...after } = input;
        await recordDashboardActivity(tx, ctx.session, guildId, {
          kind: "ECONOMY_SETTINGS",
          before: Object.fromEntries(
            before.map((row) => [row.settingKey, row.settingValue])
          ),
          after,
        });
        return { saved: true };
      });
    }),
});
