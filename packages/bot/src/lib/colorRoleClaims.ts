import { colors } from '@bbc-bot/node/colorRoles.cjs';
import { DiscordAPIError, RESTJSONErrorCodes, type Guild } from 'discord.js';
import { trpcNode } from '../trpc';

export async function processColorRoleClaims(guild: Guild) {
  const claims = await trpcNode.colorRole.due.query({ guildId: guild.id });
  if (!claims.length) return;
  const roles = await guild.roles.fetch();

  for (const claim of claims) {
    const key = { guildId: guild.id, id: claim.id };
    try {
      const role = roles.get(claim.roleId);
      const member = role && await guild.members.fetch({ user: claim.userDiscordId, force: true })
        .catch(error => {
          if (error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.UnknownMember) return null;
          throw error;
        });

      if (!role || !member) {
        await trpcNode.colorRole.close.mutate(key);
        continue;
      }

      let hasRole = member.roles.cache.has(role.id);
      if (hasRole && !claim.delivered && !claim.deliveryStarted) {
        // A role found before the first add belongs to an outside assignment.
        await trpcNode.colorRole.close.mutate(key);
        continue;
      }
      if (claim.expiresAt.getTime() > Date.now() && !claim.delivered && !hasRole) {
        const hasOtherColor = colors.some(color => member.roles.cache.has(color.value));
        const missingVoucher = claim.voucherRoleId && !claim.deliveryStarted &&
          !member.roles.cache.has(claim.voucherRoleId);
        const uneditableVoucher = claim.voucherRoleId && member.roles.cache.has(claim.voucherRoleId) &&
          !roles.get(claim.voucherRoleId)?.editable;
        if (!role.editable || hasOtherColor || missingVoucher || uneditableVoucher) {
          await trpcNode.colorRole.close.mutate(key);
          continue;
        }
        const started = await trpcNode.colorRole.startDelivery.mutate(key);
        if (!started.count) continue;
        await member.roles.add(role, 'Casino shop color role redeemed');
        hasRole = true;
      }
      if (hasRole && !claim.delivered) {
        // Keep delivery pending until consumption succeeds, including after a restart.
        if (claim.voucherRoleId && member.roles.cache.has(claim.voucherRoleId)) {
          await member.roles.remove(claim.voucherRoleId, 'Casino shop color role voucher consumed');
        }
        await trpcNode.colorRole.markDelivered.mutate(key);
      }
      if (claim.expiresAt.getTime() <= Date.now()) {
        if (hasRole) await member.roles.remove(role, 'Casino shop color role expired');
        await trpcNode.colorRole.close.mutate(key);
      }
    } catch (error) {
      // A transient Discord/API failure leaves the claim eligible for the next pass.
      console.error(`Could not process color role claim ${claim.id}`, error);
    }
  }
}
