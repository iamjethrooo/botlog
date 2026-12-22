import { TRPCError } from '@trpc/server';
import type { RESTGetAPICurrentUserGuildsResult, APIGuildMember } from 'discord-api-types/v10';
import type { Context } from './createContext';
import { discordRequest } from './discord';

const administrator = BigInt(8);
const inFlightGuilds = new Map<string, Promise<RESTGetAPICurrentUserGuildsResult>>();

export async function managedGuilds(ctx: Context) {
  const user = ctx.session?.user;
  if (!user?.id || !user.discordId) {
    throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Your session is missing or has expired. Sign in with Discord again.' });
  }

  const account = await ctx.prisma.account.findUnique({
    where: { provider_providerAccountId: { provider: 'discord', providerAccountId: user.discordId } },
    select: { userId: true, access_token: true },
  });
  if (account?.userId !== user.id || !account.access_token) {
    throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Your Discord login has expired. Sign in with Discord again.' });
  }

  const accessToken = account.access_token;
  // The server navigation and report may verify the same login concurrently.
  // Share only active requests so later checks still see changed permissions.
  let request = inFlightGuilds.get(accessToken);
  if (!request) {
    request = discordRequest<RESTGetAPICurrentUserGuildsResult>(
      'https://discord.com/api/v10/users/@me/guilds?limit=200',
      { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(8000) },
      'Fetching your guilds',
    ).finally(() => inFlightGuilds.delete(accessToken));
    inFlightGuilds.set(accessToken, request);
  }
  const guilds = await request;
  return {
    accessToken,
    guilds: guilds.filter(guild => guild.owner === true ||
      (typeof guild.permissions === 'string' && /^\d+$/.test(guild.permissions) &&
        (BigInt(guild.permissions) & administrator) === administrator)),
  };
}

export async function requireGuildManager(ctx: Context, guildId: string) {
  const { guilds, accessToken } = await managedGuilds(ctx);
  if (!guilds.some(guild => guild.id === guildId)) {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'You must own this server or have Administrator permission to use this page.' });
  }
  return accessToken;
}

// Wallets and catalog items are shared. Only the configured server may administer them.
export const staffCapabilities = ['ANNOUNCEMENTS', 'GIVEAWAYS', 'SHOP', 'EVENTS'] as const;
export type StaffCapability = typeof staffCapabilities[number];

export async function requireEconomyManager(ctx: Context, guildId: string, capability?: StaffCapability) {
  if (!ctx.session?.user?.id || !ctx.session.user.discordId) throw new TRPCError({ code: 'UNAUTHORIZED' });
  if (!process.env.GUILD_ID) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'The economy server has not been configured. Ask an administrator to complete Botlog setup.' });
  if (guildId !== process.env.GUILD_ID) throw new TRPCError({ code: 'FORBIDDEN', message: 'Manage the shared economy from the configured server.' });
  try {
    return await requireGuildManager(ctx, guildId);
  } catch (error) {
    if (!capability || !(error instanceof TRPCError) || error.code !== 'FORBIDDEN') throw error;
    const grants = await ctx.prisma.staffGrant.findMany({ where: { guildId, capability }, select: { roleId: true } });
    if (grants.length) {
      const member = await discordRequest<APIGuildMember>(
        `https://discord.com/api/v10/guilds/${guildId}/members/${ctx.session.user.discordId}`,
        { headers: { Authorization: `Bot ${process.env.DISCORD_TOKEN}` } }, 'Checking staff roles',
      );
      if (grants.some(grant => member.roles.includes(grant.roleId))) return '';
    }
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Your Discord roles do not grant access to this tool. Ask a server administrator to review staff access.' });
  }
}
