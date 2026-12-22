import { TRPCError } from "@trpc/server";
import type { Context } from "./createContext";
import { discordRequest } from "./discord";

export function sessionUser(ctx: Context) {
  const user = ctx.session?.user;
  if (!user?.id || !user.discordId)
    throw new TRPCError({
      code: "UNAUTHORIZED",
      message: "Sign in with Discord.",
    });
  return user;
}

const pending = new Map<string, Promise<unknown>>();
export async function requireCommunityMember(ctx: Context) {
  const user = sessionUser(ctx);
  const guildId = process.env.GUILD_ID;
  if (!guildId)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "The community server has not been configured. Ask an administrator to complete Botlog setup.",
    });
  const key = guildId + ":" + user.discordId;
  let request = pending.get(key);
  if (!request) {
    request = discordRequest(
      `https://discord.com/api/v10/guilds/${guildId}/members/${user.discordId}`,
      { headers: { Authorization: `Bot ${process.env.DISCORD_TOKEN}` } },
      "Checking community membership"
    ).finally(() => pending.delete(key));
    pending.set(key, request);
  }
  try {
    await request;
  } catch (error) {
    if (error instanceof TRPCError && error.code === "NOT_FOUND")
      throw new TRPCError({
        code: "FORBIDDEN",
        message:
          "Join the configured Discord community to view your member account.",
      });
    throw error;
  }
  return { userId: user.discordId, guildId };
}
