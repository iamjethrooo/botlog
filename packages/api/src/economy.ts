import type { Prisma, PrismaClient } from "@prisma/client";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { readEconomyResult } from './economyResult';

export const economyInteger = z.number().int().min(-2147483648).max(2147483647);

type FlowKind = "starting_cash" | "chat_reward" | "starboard_reward" | "wallet_adjustment" |
  "giveaway_fee" | "shop_purchase" | "robbery_fine" | "heist" | "bail" |
  "snipe" | "snipe_refund" | "starboard_fee" | "bank_adjustment" | "thieves_bank_adjustment" |
  "wallet_closed" | "bank_closed" | "daily_reward" | "community_contribution" | "starboard_refund" | "quest_reward";

type WalletContext = { kind: string; guildId?: string; eventId?: string; actorDiscordId?: string };

export async function setWalletContext(tx: Prisma.TransactionClient, context: WalletContext) {
  await tx.$executeRaw`SELECT set_config('botlog.wallet_context', ${JSON.stringify(context)}, true)`;
}

export async function recordEconomyFlow(
  tx: Prisma.TransactionClient,
  guildId: string | null | undefined,
  kind: FlowKind,
  { supply = 0, bank = 0 }: { supply?: number; bank?: number },
) {
  if (!guildId || (supply === 0 && bank === 0)) return;

  await tx.economyFlow.create({
    data: { guildId, kind, supplyDelta: BigInt(supply), bankDelta: BigInt(bank) },
  });
}

// Only retry errors that guarantee the transaction was rolled back. Never retry
// transport/commit-unknown errors, and never put Discord side effects here.
export async function economyTransaction<T>(
  prisma: PrismaClient,
  operation: (tx: Prisma.TransactionClient) => Promise<T>,
  context?: WalletContext,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(async tx => {
        if (context) {
          await setWalletContext(tx, context);
        }
        return operation(tx);
      }, { isolationLevel: "Serializable" });
    } catch (error) {
      const code = (error as { code?: string }).code;
      // P2002 can occur when concurrent transfers create the same recipient or
      // concurrent purchases create the same compound inventory key.
      if (attempt >= 2 || (code !== "P2034" && code !== "P2002")) throw error;
    }
  }
}

export function economyError(message: string): never {
  throw new TRPCError({ code: "BAD_REQUEST", message });
}

export async function economySetting(tx: Prisma.TransactionClient, key: string) {
  const setting = await tx.setting.findUnique({ where: { settingKey: key } });
  return economySettingNumber(key, setting?.settingValue);
}

function economySettingNumber(key: string, text?: string, allowNegative = false) {
  const value = Number(text);
  if (!text?.trim() || !Number.isFinite(value) || (!allowNegative && value < 0)) {
    throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: `The ${key} economy setting is invalid. Ask an administrator to correct it before using this feature.` });
  }
  return value;
}

export async function economySettings<K extends string>(
  tx: Prisma.TransactionClient,
  keys: readonly K[],
  signedKeys: readonly K[] = [],
) {
  const rows = await tx.setting.findMany({ where: { settingKey: { in: [...keys] } } });
  const values = new Map(rows.map(row => [row.settingKey, row.settingValue]));
  return Object.fromEntries(keys.map(key => [key, economySettingNumber(key, values.get(key), signedKeys.includes(key))])) as Record<K, number>;
}

export const discordEventId = z.string().regex(/^\d{17,20}$/);

export function dailyRewardWindow(now = new Date()) {
  const day = new Date(now.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
  return { day, nextClaimAt: new Date(Date.parse(`${day}T00:00:00+08:00`) + 24 * 60 * 60 * 1000) };
}

export async function economyOperation<T extends Prisma.InputJsonObject>(
  prisma: PrismaClient,
  eventId: string,
  kind: string,
  userDiscordId: string,
  operation: (tx: Prisma.TransactionClient) => Promise<T>,
  context?: Omit<WalletContext, 'kind' | 'eventId'>,
): Promise<T> {
  return economyTransaction(prisma, async tx => {
    const previous = await tx.economyOperation.findUnique({ where: { kind_eventId: { kind, eventId } } });
    if (previous) {
      if (previous.userDiscordId !== userDiscordId) {
        throw new TRPCError({ code: "CONFLICT", message: "This Discord event was already recorded." });
      }
      return readEconomyResult(previous) as T;
    }

    const result = await operation(tx);
    await tx.economyOperation.create({ data: { eventId, kind, userDiscordId, result } });
    return result;
  }, { kind, eventId, ...context });
}

// Older API callers may still send epoch text; storage uses Date values only.
export const epochMillisText = z.string().trim().regex(/^\d{1,15}$/)
  .refine(value => Number(value) <= 253402300799000, "Invalid epoch milliseconds");

export function cooldownDate(value: string) {
  const millis = Number(value);
  return millis === 0 ? null : new Date(millis);
}

export async function consumeStock(tx: Prisma.TransactionClient, itemId: number) {
  const stock = await tx.item.updateMany({
    where: { id: itemId, stock: { gt: 0 } },
    data: { stock: { decrement: 1 } },
  });
  if (stock.count === 0) {
    const item = await tx.item.findUnique({ where: { id: itemId } });
    if (!item || item.stock >= 0) economyError("This item is sold out.");
    // Negative stock is an unlimited-stock sentinel, not a counter.
  }
}
