import type { User } from 'discord.js';
import { trpcNode } from '../trpc';

export async function adjustStaffWallets(targets: User[], amount: number, eventId: string, guildId: string, actorId: string, initialize = true) {
  if (!Number.isInteger(amount) || amount < -2147483648 || amount > 2147483647) {
    throw new Error('Enter a whole number of coins within the supported range.');
  }
  let succeeded = 0;
  let skipped = 0;
  const failed: string[] = [];
  // Await each update to bound API load and report partial outcomes accurately.
  for (const user of targets) {
    try {
      const result = await trpcNode.user.adjustWallet.mutate({ eventId, guildId, actorId, id: user.id, name: user.username, cash: amount, initialize });
      if (result.skipped) skipped++;
      else succeeded++;
    } catch {
      failed.push(user.id);
    }
  }
  return { succeeded, skipped, failed };
}

export function adjustmentSummary(result: Awaited<ReturnType<typeof adjustStaffWallets>>, amount: number) {
  return 'Updated ' + result.succeeded + ' wallet(s) by ' + amount + ' coins each.' +
    (result.skipped ? ' Skipped ' + result.skipped + ' member(s) without a wallet.' : '') + (result.failed.length
    ? ' Could not confirm ' + result.failed.length + ': ' + result.failed.map(id => '<@' + id + '>').join(', ') +
      '. Check coin history before retrying with a new command.'
    : ' All updates completed.');
}
