import { colors, colorVouchers } from '@bbc-bot/node/colorRoles.cjs';
import { z } from 'zod';
import { discordEventId, economyError, economyTransaction } from '../economy';
import { botProcedure, t } from '../trpc';
const claimKey = z.object({ guildId: discordEventId, id: discordEventId });
const voucher = z.enum(['Color Role', 'Color Role S']);

export const colorRoleRouter = t.router({
  redeem: botProcedure.input(claimKey.extend({
    userDiscordId: discordEventId,
    roleId: discordEventId.refine(id => colors.some(color => color.value === id)),
    voucher,
  })).mutation(({ ctx, input }) => economyTransaction(ctx.prisma, async tx => {
    const { id, guildId, userDiscordId, roleId } = input;
    const existing = await tx.colorRoleClaim.findUnique({
      where: { guildId_userDiscordId: { guildId, userDiscordId } },
    });
    if (existing?.id === id) return existing;
    if (existing) economyError('You already have a color role claim in progress. Wait for it to finish or expire.');

    return tx.colorRoleClaim.create({ data: {
      id, guildId, userDiscordId, roleId, voucherRoleId: colorVouchers[input.voucher].roleId,
      expiresAt: new Date(Date.now() + colorVouchers[input.voucher].days * 86_400_000),
    } });
  })),

  due: botProcedure.input(claimKey.pick({ guildId: true })).query(({ ctx, input }) =>
    ctx.prisma.colorRoleClaim.findMany({
      where: { guildId: input.guildId, OR: [{ delivered: false }, { expiresAt: { lte: new Date() } }] },
      orderBy: { expiresAt: 'asc' },
    })),

  markDelivered: botProcedure.input(claimKey).mutation(({ ctx, input }) =>
    ctx.prisma.colorRoleClaim.updateMany({ where: input, data: { delivered: true } })),

  startDelivery: botProcedure.input(claimKey).mutation(({ ctx, input }) =>
    ctx.prisma.colorRoleClaim.updateMany({ where: input, data: { deliveryStarted: true } })),

  close: botProcedure.input(claimKey).mutation(({ ctx, input }) =>
    economyTransaction(ctx.prisma, async tx => {
      const claim = await tx.colorRoleClaim.findFirst({ where: input });
      if (!claim) return;

      // Only older claims charged inventory. Delete and refund those together.
      await tx.colorRoleClaim.deleteMany({ where: input });
      if (!claim.delivered && claim.itemId !== null) {
        const { userDiscordId, itemId } = claim;
        await tx.inventory.upsert({
          where: { userDiscordId_itemId: { userDiscordId, itemId } },
          create: { userDiscordId, itemId, amount: 1 },
          update: { amount: { increment: 1 } },
        });
      }
    })),
});
