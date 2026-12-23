import { botProcedure, t } from "../trpc";
import { z } from "zod";
import { requireEconomyManager } from '../guildAccess';
import { recordDashboardActivity } from '../dashboardActivity';
import { consumeStock, discordEventId, economyError, economyInteger, economyOperation, economySetting, economyTransaction, recordEconomyFlow } from "../economy";
import type { Prisma } from '@prisma/client';
import { TRPCError } from '@trpc/server';

const systemItemKeys = new Map([
  ["fake id", "FAKE_ID"],
  ["bodyguard", "BODYGUARD"],
  ["refresher orb", "REFRESHER_ORB"],
  ["luck potion", "LUCK_POTION"],
  ["unstable potion", "UNSTABLE_POTION"],
  ["fortune amulet", "FORTUNE_AMULET"],
  ["sentry ward", "SENTRY_WARD"],
]);

export const itemRouter = t.router({
  page: botProcedure.input(z.object({ page: z.number().int().min(0).max(100000).default(0) })).query(async ({ ctx, input }) => {
    const [rows, total] = await Promise.all([
      ctx.prisma.item.findMany({ orderBy: [{ buyPrice: 'asc' }, { id: 'asc' }], skip: input.page * 4, take: 5 }),
      ctx.prisma.item.count(),
    ]);
    return { items: rows.slice(0, 4), hasMore: rows.length > 4, total };
  }),
  search: botProcedure.input(z.object({ prefix: z.string().max(100) })).query(({ ctx, input }) => ctx.prisma.item.findMany({
    where: { name: { startsWith: input.prefix, mode: 'insensitive' } },
    orderBy: [{ buyPrice: 'asc' }, { id: 'asc' }], take: 25, select: { name: true },
  })),
  findForPurchase: botProcedure.input(z.object({ nameOrNumber: z.string().min(1).max(100) })).query(async ({ ctx, input }) => {
    const number = Number(input.nameOrNumber);
    if (!Number.isNaN(number)) {
      if (!Number.isSafeInteger(number) || number < 1 || number > 2147483647) return { item: null };
      const rows = await ctx.prisma.item.findMany({ orderBy: [{ buyPrice: 'asc' }, { id: 'asc' }], skip: number - 1, take: 1 });
      return { item: rows[0] ?? null };
    }
    return { item: await ctx.prisma.item.findFirst({ where: { name: { equals: input.nameOrNumber, mode: 'insensitive' } },
      orderBy: [{ buyPrice: 'asc' }, { id: 'asc' }] }) };
  }),
  catalog: t.procedure.input(z.object({ guildId: z.string(), search: z.string().trim().max(100).default(''),
    cursor: z.number().int().positive().optional() })).query(async ({ ctx, input }) => {
    await requireEconomyManager(ctx, input.guildId, 'SHOP');
    const rows = await ctx.prisma.item.findMany({ where: {
      ...(input.search ? { name: { contains: input.search, mode: 'insensitive' as const } } : {}),
      ...(input.cursor ? { id: { gt: input.cursor } } : {}),
    }, orderBy: { id: 'asc' }, take: 26 });
    return { items: rows.slice(0, 25), nextCursor: rows.length > 25 ? rows[24]!.id : undefined };
  }),
  save: t.procedure.input(z.object({ guildId: z.string(), id: z.number().int().positive().optional(),
    name: z.string().trim().min(1).max(100), description: z.string().max(2000), emoji: z.string().max(100),
    buyPrice: economyInteger.nonnegative(), stock: economyInteger, stackable: z.boolean(), consumable: z.boolean(),
    percentage: z.boolean(), roleGiven: z.string().regex(/^(\d{17,20})?$/) }))
    .mutation(async ({ ctx, input }) => {
      const managerAccess = await requireEconomyManager(ctx, input.guildId, 'SHOP');
      const { guildId, id, ...data } = input;
      return economyTransaction(ctx.prisma, async tx => {
        const before = id ? await tx.item.findUnique({ where: { id } }) : null;
        if (id && !before) economyError('The item no longer exists.');
        if (managerAccess === '' && (before?.roleGiven || data.roleGiven))
          throw new TRPCError({ code: 'FORBIDDEN', message: 'Only an administrator may create or edit items that grant a Discord role.' });
        // A display-name edit must never change a special item's stable identity.
        const key = systemItemKeys.get(data.name.toLowerCase());
        const canonical = !id && key ? await tx.item.findUnique({ where: { systemKey: key }, select: { id: true } }) : null;
        const item = id ? await tx.item.update({ where: { id }, data }) :
          await tx.item.create({ data: { ...data, systemKey: canonical ? undefined : key } });
        await recordDashboardActivity(tx, ctx.session, guildId, { kind: 'ITEM_CHANGE',
          before: before ? { ...before } : {}, after: { ...item } });
        return item;
      });
    }),
  update: botProcedure.input(z.object({ id: z.number().int().positive(), name: z.string().trim().min(1).max(100).optional(),
    description: z.string().max(2000).optional(), buyPrice: economyInteger.nonnegative().optional(), stock: economyInteger.optional() }))
    .mutation(async ({ ctx, input }) => {
      const { id, ...data } = input;
      return economyTransaction(ctx.prisma, tx => tx.item.update({ where: { id }, data }));
    }),
  purchase: botProcedure
    .input(z.object({
      userId: z.string().min(1),
      guildId: z.string().min(1),
      itemId: z.number().int(),
      // Refuse a catalog role change between command preflight and payment.
      roleGiven: z.string().nullable(),
      requestId: z.string().uuid().optional(),
      eventId: discordEventId.optional(),
      expectedPrice: economyInteger.nonnegative().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const purchase = async (tx: Prisma.TransactionClient) => {
      const { userId, guildId, itemId } = input;
      const user = await tx.user.findUnique({ where: { discordId: userId } });
      const item = await tx.item.findUnique({ where: { id: itemId } });
      if (!user || !item) economyError("The user or item no longer exists.");
      if (item.roleGiven !== input.roleGiven) economyError("This item's role reward changed while you were buying it. Reopen the shop and review the item before buying again.");
      const bodyguard = item.systemKey === "BODYGUARD";
      const refresher = item.systemKey === "REFRESHER_ORB";
      const special = bodyguard || refresher;
      const rolePurchase = !special && !!item.roleGiven;
      const ensureDelivery = async (amount: number) => {
        const id = `role:${guildId}:${userId}:${itemId}:${item.roleGiven}`;
        await tx.recoveryAction.upsert({ where: { id }, update: { status: 'PENDING', note: null }, create: { id, guildId, userDiscordId: userId, kind: 'ROLE_DELIVERY', roleId: item.roleGiven, amount } });
        return id;
      };
      const key = { userDiscordId_itemId: { userDiscordId: userId, itemId } };
      const owned = await tx.inventory.findUnique({ where: key });
      // A role entitlement is durable across bot restarts and failed Discord
      // requests. Re-delivery never debits cash, bank or stock again.
      if (rolePurchase && owned && owned.amount > 0) {
        return { item, buyPrice: 0, roleGiven: item.roleGiven, recovery: true, deliveryId: await ensureDelivery(0) };
      }
      const buyPrice = item.percentage ? Math.round(user.cash * item.buyPrice / 100) : item.buyPrice;
      if (!Number.isSafeInteger(buyPrice) || buyPrice < 0 || buyPrice > 2147483647) {
        economyError("This item has an invalid price. Ask an administrator to correct it before buying.");
      }
      if (input.expectedPrice !== undefined && buyPrice !== input.expectedPrice) economyError('The price changed. Review the current price before buying.');
      if (user.cash < buyPrice) economyError(`You do not have enough money to buy a **${item.name}**!`);
      const now = Date.now();
      if (refresher) {
        const cooldown = await economySetting(tx, "robCooldown");
        if ((now - Number(user.lastRobAt)) / 1000 > cooldown) {
          economyError("You can only buy a **Refresher Orb** when `rob` is on cooldown!");
        }
      } else if (bodyguard) {
        const duration = await economySetting(tx, "bodyguardDuration");
        const lastHiredAt = Number(user.lastBodyguardAt);
        if (lastHiredAt + Math.round(duration * 1000) > now) {
          economyError("You already have a `Bodyguard`!");
        }
        if (lastHiredAt + 432000000 >= now) {
          economyError(`You can only hire a \`Bodyguard\` every 5 days. Come back <t:${Math.round(lastHiredAt / 1000) + 432000}:R>`);
        }
      } else if (!rolePurchase && !item.stackable && owned) {
        economyError(`You already have a **${item.name}**!`);
      }
      const debit = await tx.user.updateMany({
        where: { discordId: userId, cash: { gte: buyPrice } },
        data: {
          cash: { decrement: buyPrice },
          ...(bodyguard ? { lastBodyguardAt: new Date(now) } : {}),
          ...(refresher ? { lastRobAt: null } : {}),
        },
      });
      if (debit.count !== 1) economyError("You do not have enough money for this purchase.");
      await consumeStock(tx, itemId);
      if (!special) {
        await tx.inventory.upsert({
          where: key,
          create: { userDiscordId: userId, itemId, amount: 1 },
          update: rolePurchase ? { amount: 1 } : { amount: { increment: 1 } },
        });
      }
      await tx.guild.update({ where: { id: guildId }, data: { bank: { increment: buyPrice } } });
      await tx.itemPurchase.create({ data: { guildId, userDiscordId: userId, itemId: item.id, itemName: item.name, paid: buyPrice } });
      await recordEconomyFlow(tx, guildId, "shop_purchase", { bank: buyPrice });
      return { item, buyPrice, roleGiven: rolePurchase ? item.roleGiven : null, recovery: false, deliveryId: rolePurchase ? await ensureDelivery(buyPrice) : null };
      };
      if (!input.requestId) return economyTransaction(ctx.prisma, purchase, {
        kind: 'shop_purchase', guildId: input.guildId, eventId: input.eventId, actorDiscordId: input.userId,
      });
      const saved = await economyOperation(ctx.prisma, input.requestId, 'web_purchase', input.userId,
        async tx => ({ ...(await purchase(tx)), guildId: input.guildId, expectedPrice: input.expectedPrice ?? null }),
        { guildId: input.guildId, actorDiscordId: input.userId });
      if (saved.guildId !== input.guildId || saved.item.id !== input.itemId || saved.expectedPrice !== (input.expectedPrice ?? null))
        economyError('This purchase request already has different details.');
      return saved;
    }),
  getItemById: botProcedure
    .input(
      z.object({
        id: z.number(),
      })
    )
    .query(async ({ ctx, input }) => {
      const { id } = input;

      const item = await ctx.prisma.item.findUnique({
        where: {
          id: id,
        },
      });

      return { item };
    }),
  getAll: botProcedure.query(async ({ ctx }) => {
    const allItems = await ctx.prisma.item.findMany({
      orderBy: [
        {
          buyPrice: "asc",
        },
        {
          id: "asc",
        },
      ],
    });

    return { allItems };
  }),
  create: botProcedure
    .input(
      z.object({
        name: z.string(),
        emoji: z.string(),
        description: z.string(),
        buyPrice: economyInteger.nonnegative(),
        stock: economyInteger,
        stackable: z.boolean(),
        consumable: z.boolean(),
        roleGiven: z.string(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const {
        name,
        emoji,
        description,
        buyPrice,
        stock,
        stackable,
        consumable,
        roleGiven,
      } = input;
      const item = await economyTransaction(ctx.prisma, async tx => {
        const key = systemItemKeys.get(name.toLowerCase());
        const canonical = key && await tx.item.findUnique({ where: { systemKey: key }, select: { id: true } });
        return tx.item.create({
          data: { name, emoji, description, buyPrice, stock, stackable, consumable, roleGiven,
            systemKey: canonical ? undefined : key },
        });
      });

      return { item };
    }),
  buyItem: botProcedure
    .input(
      z.object({
        id: z.number(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id } = input;

      const stock = await economyTransaction(ctx.prisma, async (tx) => {
        await consumeStock(tx, id);
        return tx.item.findUnique({ where: { id } });
      });

      return { stock };
    }),
});
