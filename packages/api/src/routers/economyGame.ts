import type { Prisma } from "@prisma/client";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { discordEventId, economyError, economyInteger, economyOperation, economySettings, recordEconomyFlow } from "../economy";
import { botProcedure, t } from "../trpc";
import { boundedArray } from '../boundedArray';

const playerIds = boundedArray(discordEventId, 100000, 1).refine(ids => new Set(ids).size === ids.length);
const game = z.object({ eventId: discordEventId, guildId: discordEventId, leaderId: discordEventId, playerIds });

function splitCoins(total: number, ids: string[]) {
  const share = Math.floor(total / ids.length);
  const remainder = total % ids.length;
  return ids.map((id, index) => ({ id, amount: share + (index < remainder ? 1 : 0) }));
}

async function loadPlayers(tx: Prisma.TransactionClient, ids: string[]) {
  const users = await tx.user.findMany({ where: { discordId: { in: ids } } });
  if (users.length !== ids.length) economyError("No economy account was found for a participant. Ask an administrator to check their account.");
  const byId = new Map(users.map(user => [user.discordId, user]));
  const players = ids.map(id => byId.get(id)!);
  if (players.some(user => user.jailDurationSeconds &&
      Number(user.lastHeistAt) + user.jailDurationSeconds * 1000 > Date.now())) {
    economyError("A participant is still serving jail time.");
  }
  return players;
}

function sameCrew(result: { playerIds?: string[]; shares: { id: string }[] }, ids: string[]) {
  const recorded = result.playerIds ?? result.shares.map(share => share.id);
  if (recorded.length !== ids.length) return false;
  // Older failed holdups stored database order, not the submitted crew order.
  // Keep those receipts replayable while binding new receipts to exact ordering.
  return result.playerIds
    ? recorded.every((id, index) => id === ids[index])
    : ids.every(id => recorded.includes(id));
}

function affordableAmount(balance: number, rate: number) {
  const available = Math.max(0, balance);
  return Math.round(available * Math.min(1, rate));
}

export const economyGameRouter = t.router({
  settleHoldup: botProcedure
    .input(game.extend({ victimId: discordEventId }))
    .mutation(async ({ ctx, input }) => {
      const { eventId, guildId, leaderId, victimId, playerIds: ids } = input;
      if (!ids.includes(leaderId) || ids.includes(victimId)) economyError("The holdup leader must participate, and the target cannot be a participant.");

      const roll = Math.random();
      const result = await economyOperation(ctx.prisma, eventId, "holdup", leaderId, async tx => {
        const settings = await economySettings(tx, [
          "holdupBaseRate", "holdupAdditionalRate", "holdupBaseChance", "holdupAdditionalChance",
          "holdupCooldown", "holdupMaxMembers",
        ]);
        if (ids.length > settings.holdupMaxMembers) economyError("Too many holdup participants.");
        const players = await loadPlayers(tx, ids);
        const victim = await tx.user.findUnique({ where: { discordId: victimId } });
        if (!victim) economyError("No economy account was found for the target. Ask an administrator to check their account.");
        const now = Date.now();
        const recent = await tx.holdupLog.findFirst({
          where: {
            OR: ids.map(id => ({ participants: { array_contains: [id] } })),
            timestamp: { gt: new Date(now - settings.holdupCooldown * 1000) },
          },
          select: { id: true },
        });
        if (recent) {
          economyError("A participant is still on holdup cooldown.");
        }
        const lastSuccess = await tx.holdupLog.findFirst({
          where: { victimId, success: true },
          orderBy: [{ timestamp: "desc" }, { id: "desc" }],
        });
        if (lastSuccess && now < lastSuccess.timestamp.getTime() + 12 * 60 * 60 * 1000) {
          economyError("The target was held up recently.");
        }

        const extraPlayers = ids.length - 1;
        const rate = settings.holdupBaseRate + settings.holdupAdditionalRate * extraPlayers;
        const chance = settings.holdupBaseChance + settings.holdupAdditionalChance * extraPlayers;
        const success = roll < Math.min(1, chance);
        const loot = success ? affordableAmount(victim.cash, rate) : 0;
        const shares = success
          ? splitCoins(loot, ids)
          : players.map(player => ({ id: player.discordId, amount: affordableAmount(player.cash, rate) }));
        const total = shares.reduce((sum, share) => sum + share.amount, 0);
        await tx.user.update({
          where: { discordId: victimId },
          data: { cash: { increment: success ? -total : total } },
        });
        for (const share of shares) {
          await tx.user.update({
            where: { discordId: share.id },
            data: { cash: { increment: success ? share.amount : -share.amount } },
          });
        }
        await tx.holdupLog.create({ data: { leaderId, victimId, participants: ids, success, totalLoot: loot } });
        return { guildId, victimId, playerIds: ids, success, total, shares };
      }, { guildId, actorDiscordId: leaderId });
      if (result.guildId !== guildId || result.victimId !== victimId || !sameCrew(result, ids)) {
        throw new TRPCError({ code: "CONFLICT", message: "Retry the original holdup participants and target." });
      }
      return result;
    }),

  settleHeist: botProcedure
    .input(game)
    .mutation(async ({ ctx, input }) => {
      const { eventId, leaderId, guildId, playerIds: ids } = input;
      if (!ids.includes(leaderId)) economyError("The heist leader must be a participant.");

      const roll = Math.random();
      const result = await economyOperation(ctx.prisma, eventId, "heist", leaderId, async tx => {
        const settings = await economySettings(tx, [
          "heistBaseRate", "heistAdditionalRate", "heistBaseChance", "heistAdditionalChance",
          "heistCooldown", "heistMaxMembers", "heistJailTime", "heistReducedJailTime",
        ]);
        if (ids.length > settings.heistMaxMembers) economyError("Too many heist participants.");
        const players = await loadPlayers(tx, ids);
        const now = new Date();
        if (players.some(player => now.getTime() - Number(player.lastHeistAt)
          < settings.heistCooldown * 1000)) {
          economyError("A participant is still on heist cooldown.");
        }
        const guild = await tx.guild.findUnique({ where: { id: guildId } });
        if (!guild) economyError("The server bank has not been set up. Ask an administrator to review the economy setup.");

        const extraPlayers = ids.length - 1;
        const rate = settings.heistBaseRate + settings.heistAdditionalRate * extraPlayers;
        const chance = settings.heistBaseChance + settings.heistAdditionalChance * extraPlayers;
        const success = roll < Math.min(1, chance);
        const total = success ? affordableAmount(guild.bank, rate) : 0;
        const shares = splitCoins(total, ids);
        const jailTime = success ? 0 : economyInteger.nonnegative().parse(Math.max(0, Math.round(
          settings.heistJailTime - settings.heistReducedJailTime * extraPlayers,
        )));
        const jailRoleId = jailTime > 0
          ? (await tx.setting.findUnique({ where: { settingKey: 'roleIdInmate' } }))?.settingValue ?? null : null;
        if (jailTime > 0 && !jailRoleId) economyError('Configure the inmate role before starting a heist.');
        if (success) {
          await tx.guild.update({ where: { id: guildId }, data: { bank: { decrement: total } } });
          await recordEconomyFlow(tx, guildId, "heist", { bank: -total });
        }
        for (const share of shares) {
          await tx.user.update({
            where: { discordId: share.id },
            data: {

              lastHeistAt: now,
              ...(success ? { cash: { increment: share.amount } } :
                { jailDurationSeconds: jailTime }),
            },
          });
          if (jailRoleId) await tx.recoveryAction.create({ data: {
            id: `jail:${eventId}:${share.id}`, guildId, userDiscordId: share.id, kind: 'JAIL_ROLE', roleId: jailRoleId,
            expiresAt: new Date(now.getTime() + jailTime * 1000),
          } });
        }
        return { guildId, playerIds: ids, success, total, shares, jailTime, jailRoleId };
      }, { guildId, actorDiscordId: leaderId });
      if (result.guildId !== guildId || !sameCrew(result, ids)) {
        throw new TRPCError({ code: "CONFLICT", message: "Retry the original heist participants." });
      }
      return result;
    }),

  settleWager: botProcedure
    .input(game.extend({
      kind: z.enum(["coinflip", "roulette"]),
      loserId: discordEventId,
      bet: economyInteger.nonnegative(),
    }))
    .mutation(async ({ ctx, input }) => {
      const { eventId, guildId, kind, loserId, leaderId, bet, playerIds: ids } = input;
      if (ids.length < 2 || !ids.includes(leaderId) || !ids.includes(loserId)) {
        economyError("A wager requires at least two participants, including the leader and the losing player.");
      }
      const result = await economyOperation(ctx.prisma, eventId, kind, leaderId, async tx => {
        const scope = { guildId, playerIds: ids, bet };
        const players = await loadPlayers(tx, ids);
        if (players.some(player => player.cash < bet)) return { ...scope, status: "funds" } as const;

        const now = new Date();
        if (kind === "coinflip") {
          if (ids.length !== 2 || bet > 200) economyError("A coin flip requires exactly two players and a wager of no more than 200 coins.");
          const { coinflipCooldown } = await economySettings(tx, ["coinflipCooldown"]);
          if (players.some(player => now.getTime() - Number(player.lastCoinFlipAt)
            < coinflipCooldown * 1000)) {
            return { ...scope, status: "cooldown" } as const;
          }
        } else {
          const { rrMinBet, rrMaxBet, rrMaxPlayers } = await economySettings(tx, ["rrMinBet", "rrMaxBet", "rrMaxPlayers"]);
          if (bet === 0 || bet < rrMinBet || bet > rrMaxBet || ids.length > rrMaxPlayers) {
            economyError("Roulette requires a positive wager within the configured minimum and maximum, and no more than the configured player limit.");
          }
        }

        const shares = splitCoins(bet, ids.filter(id => id !== loserId));
        for (const { id, amount } of [...shares, { id: loserId, amount: -bet }]) {
          await tx.user.update({
            where: { discordId: id },
            data: {
              cash: { increment: amount },
              ...(kind === "coinflip" ? { lastCoinFlipAt: now } : {}),
            },
          });
        }
        return { ...scope, status: "settled", loserId, shares } as const;
      }, { guildId, actorDiscordId: leaderId });
      if (result.guildId !== guildId || result.bet !== bet || result.playerIds.length !== ids.length ||
        result.playerIds.some(id => !ids.includes(id))) {
        economyError("This wager has already been recorded.");
      }
      return result;
    }),
});
