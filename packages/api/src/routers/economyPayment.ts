import { z } from "zod";
import { discordEventId, economyError, economyInteger, economyOperation, economySetting, economyTransaction, recordEconomyFlow, setWalletContext } from "../economy";
import { botProcedure, t } from "../trpc";
import { readEconomyResult } from '../economyResult';

const snipePayment = z.object({ eventId: discordEventId, userId: discordEventId });
const snipeResult = z.object({
  amount: economyInteger.nonnegative(), paid: z.boolean(), refunded: z.boolean(), guildId: discordEventId.optional(),
});

export const economyPaymentRouter = t.router({
  prepareStarboard: botProcedure.input(z.object({ guildId: discordEventId, userId: discordEventId, sourceMessageId: discordEventId, sourceChannelId: discordEventId, free: z.boolean() }))
    .mutation(async ({ ctx, input }) => economyTransaction(ctx.prisma, async tx => {
      const id = 'starboard:' + input.sourceMessageId;
      const previous = await tx.recoveryAction.findUnique({ where: { id } });
      if (previous) return { status: 'review' as const };
      if (await tx.starboardMessage.findUnique({ where: { messageId: input.sourceMessageId } })) return { status: 'already' as const };
      const amount = input.free ? 0 : economyInteger.nonnegative().parse(await economySetting(tx, 'starboardCost'));
      const destination = await tx.setting.findUnique({ where: { settingKey: 'starboardChannelId' } });
      if (!destination || !discordEventId.safeParse(destination.settingValue).success) economyError('The starboard destination is not configured.');
      if (amount) {
        const debit = await tx.user.updateMany({ where: { discordId: input.userId, cash: { gte: amount } }, data: { cash: { decrement: amount } } });
        if (!debit.count) economyError('You do not have enough coins for this post.');
      }
      await tx.starboardMessage.create({ data: { messageId: input.sourceMessageId, channelId: input.sourceChannelId } });
      await tx.recoveryAction.create({ data: { id, guildId: input.guildId, userDiscordId: input.userId, kind: 'STARBOARD', amount,
        channelId: destination.settingValue, sourceMessageId: input.sourceMessageId, sourceChannelId: input.sourceChannelId } });
      await recordEconomyFlow(tx, input.guildId, 'starboard_fee', { supply: -amount });
      return { status: 'ready' as const, id, amount, channelId: destination.settingValue };
    }, { kind: 'starboard_fee', guildId: input.guildId, eventId: input.sourceMessageId, actorDiscordId: input.userId })),
  beginStarboard: botProcedure.input(z.object({ id: z.string() })).mutation(async ({ ctx, input }) => {
    const changed = await ctx.prisma.recoveryAction.updateMany({ where: { id: input.id, kind: 'STARBOARD', status: 'PENDING' }, data: { status: 'SENDING' } });
    return { claimed: changed.count === 1 };
  }),
  refundStarboard: botProcedure.input(z.object({ id: z.string() })).mutation(async ({ ctx, input }) => economyTransaction(ctx.prisma, async tx => {
    const action = await tx.recoveryAction.findUnique({ where: { id: input.id } });
    if (!action || action.kind !== 'STARBOARD' || !['SENDING', 'REFUNDED'].includes(action.status)) economyError('This starboard action cannot be refunded automatically.');
    if (action.status === 'REFUNDED') return { refunded: true };
    await setWalletContext(tx, { kind: 'starboard_refund', guildId: action.guildId, eventId: input.id, actorDiscordId: action.userDiscordId });
    if (action.amount) await tx.user.update({ where: { discordId: action.userDiscordId }, data: { cash: { increment: action.amount } } });
    await recordEconomyFlow(tx, action.guildId, 'starboard_refund', { supply: action.amount });
    await tx.recoveryAction.update({ where: { id: action.id }, data: { status: 'REFUNDED', note: 'Discord explicitly rejected the send; the saved fee was returned.' } });
    return { refunded: true };
  })),
  chargeSnipe: botProcedure
    .input(snipePayment.extend({ single: z.boolean(), guildId: discordEventId.optional(), channelId: discordEventId.optional() }))
    .mutation(async ({ ctx, input }) => economyOperation(ctx.prisma, input.eventId, "snipe", input.userId, async tx => {
      const amount = economyInteger.nonnegative().parse(
        await economySetting(tx, input.single ? "singleSnipeCost" : "snipeCost"),
      );
      const charged = await tx.user.updateMany({
        where: { discordId: input.userId, cash: { gte: amount } },
        data: { cash: { decrement: amount } },
      });
      const paid = charged.count === 1;
      if (paid) await recordEconomyFlow(tx, input.guildId, "snipe", { supply: -amount });
      const deliveryId = paid && input.guildId ? 'snipe:' + input.eventId : null;
      if (deliveryId) await tx.recoveryAction.create({ data: { id: deliveryId, guildId: input.guildId!, userDiscordId: input.userId, kind: 'SNIPE', amount, channelId: input.channelId } });
      return { amount: paid ? amount : 0, paid, refunded: false, deliveryId, ...(input.guildId && { guildId: input.guildId }) };
    }, { guildId: input.guildId, actorDiscordId: input.userId })),

  refundSnipe: botProcedure
    .input(snipePayment)
    .mutation(async ({ ctx, input }) => economyTransaction(ctx.prisma, async tx => {
      const where = { kind_eventId: { kind: "snipe", eventId: input.eventId } };
      const payment = await tx.economyOperation.findUnique({
        where,
      });
      const result = snipeResult.safeParse(payment ? readEconomyResult(payment) : undefined);
      if (payment?.userDiscordId !== input.userId || !result.success || !result.data.paid) {
        economyError("Snipe payment was not found.");
      }
      const { amount, refunded } = result.data;
      if (!refunded) {
        await setWalletContext(tx, { kind: 'snipe_refund', guildId: result.data.guildId, eventId: input.eventId, actorDiscordId: input.userId });
        await tx.user.update({
          where: { discordId: input.userId }, data: { cash: { increment: amount } },
        });
        await tx.economyOperation.update({ where, data: { result: { ...result.data, refunded: true } } });
        await recordEconomyFlow(tx, result.data.guildId, "snipe_refund", { supply: amount });
        await tx.recoveryAction.updateMany({ where: { id: 'snipe:' + input.eventId }, data: { status: 'REFUNDED' } });
      }
      return { amount };
    })),

  payBail: botProcedure
    .input(z.object({ guildId: discordEventId, userId: discordEventId }))
    .mutation(async ({ ctx, input }) => economyTransaction(ctx.prisma, async tx => {
      const { guildId, userId } = input;
      const user = await tx.user.findUnique({ where: { discordId: userId } });
      if (!user) economyError("No economy account was found for the selected member. Ask an administrator to check the account.");

      const sentencedAt = Number(user.lastHeistAt);
      if (!Number.isSafeInteger(sentencedAt) || sentencedAt <= 0) return { status: "missing" } as const;

      // One payment per sentence. Discord role removal can be retried after a restart.
      const eventId = `${guildId}:${userId}:${sentencedAt}`;
      await setWalletContext(tx, { kind: 'bail', guildId, eventId, actorDiscordId: userId });
      const deliveryId = 'bail:' + eventId;
      const ensureDelivery = async (amount: number) => {
        const role = await tx.setting.findUnique({ where: { settingKey: 'roleIdInmate' } });
        if (role?.settingValue) await tx.recoveryAction.upsert({ where: { id: deliveryId }, update: {}, create: { id: deliveryId, guildId, userDiscordId: userId, kind: 'BAIL_ROLE', roleId: role.settingValue, amount } });
        return role?.settingValue ? deliveryId : null;
      };
      const previous = await tx.economyOperation.findUnique({
        where: { kind_eventId: { kind: "bail", eventId } },
      });
      if (previous) {
        const { amount } = z.object({ amount: economyInteger.nonnegative() }).parse(readEconomyResult(previous));
        return { status: "paid", amount, deliveryId: await ensureDelivery(amount) } as const;
      }

      const duration = Number(user.jailDurationSeconds);
      if (!Number.isInteger(duration) || duration <= 0) return { status: "missing" } as const;
      if (Date.now() >= sentencedAt + duration * 1000)
        return { status: "expired", deliveryId: await ensureDelivery(0) } as const;

      const rate = await economySetting(tx, "heistBailRate");
      if (rate > 1 || user.cash < 0) return { status: "funds" } as const;
      const amount = Math.round(user.cash * rate);
      await tx.user.update({
        where: { discordId: userId },
        data: { cash: { decrement: amount }, jailDurationSeconds: 0 },
      });
      await tx.guild.update({ where: { id: guildId }, data: { bank: { increment: amount } } });
      await recordEconomyFlow(tx, guildId, "bail", { bank: amount });
      await tx.economyOperation.create({ data: { eventId, kind: "bail", userDiscordId: userId, result: { amount } } });
      return { status: "paid", amount, deliveryId: await ensureDelivery(amount) } as const;
    })),
});
