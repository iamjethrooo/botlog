import { createHash } from 'node:crypto';
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, DiscordAPIError, EmbedBuilder, type Client } from 'discord.js';
import { trpcNode } from '../trpc';
import { drawWinners } from './giveawayCompletion';

export async function processGiveawayRequests(client: Client) {
  for (let request of await trpcNode.giveaway.pendingRequests.query()) {
    try {
      if (request.guildId !== process.env.GUILD_ID) throw Error('Giveaway request targets a different server.');
      const payload = request.payload as { channelId?: string; prize?: string; endsAt?: string; entryFee?: number;
        numOfWinners?: number; maxEntriesPerUser?: number; hostId?: string; giveawayId?: string };
      const giveaway = request.action === 'REROLL' && payload.giveawayId
        ? await trpcNode.giveaway.getById.mutate({ giveawayId: payload.giveawayId }) : null;
      if (request.action === 'REROLL' && (!giveaway?.ended || giveaway.guildId !== request.guildId)) throw Error('A completed giveaway from this server is required.');
      const channelId = giveaway?.channelId ?? payload.channelId;
      if (!channelId) throw Error('Giveaway channel is missing.');
      const channel = await client.channels.fetch(channelId);
      if (!channel || (channel.type !== ChannelType.GuildText && channel.type !== ChannelType.GuildAnnouncement) || channel.guildId !== request.guildId) {
        throw Error('Giveaway channel is unavailable in this server.');
      }
      const progress = async (data: Omit<Parameters<typeof trpcNode.giveaway.requestProgress.mutate>[0], 'id'>) => {
        request = await trpcNode.giveaway.requestProgress.mutate({ id: request.id, ...data });
      };
      if (request.status === 'PENDING' && request.action === 'REROLL') {
        const entries = await trpcNode.giveaway.getEntries.mutate({ giveawayId: giveaway!.giveawayId });
        await progress({ status: 'DRAWN', winners: drawWinners(entries, giveaway!.numOfWinners) });
      }
      const marker = 'Giveaway request ' + request.id;
      let sentNow = false;
      if (request.status === 'PENDING' || request.status === 'DRAWN') {
        if (request.action === 'CREATE' && (!payload.endsAt || Date.parse(payload.endsAt) <= Date.now())) {
          await progress({ status: 'FAILED', error: 'The end time passed before this giveaway could be published.' });
          continue;
        }
        await progress({ status: 'SENDING', error: null });
        sentNow = true;
      }
      if (request.status === 'SENDING') {
        let message;
        if (sentNow) {
          const description = request.action === 'REROLL'
            ? 'Reroll winners: ' + (request.winners.map(id => '<@' + id + '>').join(' ') || 'No eligible participants.')
            : 'Preparing giveaway…';
          try {
            message = await channel.send({ embeds: [new EmbedBuilder().setTitle(giveaway?.prize ?? payload.prize ?? 'Giveaway')
              .setDescription(description).setFooter({ text: marker }).setColor('#9096e6')],
              nonce: createHash('sha256').update(request.id).digest('hex').slice(0, 24), enforceNonce: true,
              allowedMentions: { parse: [] } });
          } catch (error) {
            if (error instanceof DiscordAPIError && error.status >= 400 && error.status < 500 && error.status !== 429) {
              await progress({ status: request.action === 'REROLL' ? 'DRAWN' : 'PENDING', error: 'Discord rejected the announcement. Check channel permissions.' });
            }
            throw error;
          }
        } else {
          const recent = await channel.messages.fetch({ limit: 100 });
          message = request.messageId ? await channel.messages.fetch(request.messageId) :
            recent.find(candidate => candidate.author.id === client.user!.id && candidate.embeds.some(embed => embed.footer?.text === marker));
          if (!message) {
            await progress({ status: 'SENDING', error: 'Delivery is uncertain. Inspect the original channel before taking another action.' });
            continue;
          }
        }
        await progress({ status: 'PUBLISHED', messageId: message.id, error: null });
      }
      if (request.status === 'PUBLISHED' && request.messageId) {
        if (request.action === 'CREATE') {
          const giveawayId = request.messageId;
          const existing = await trpcNode.giveaway.getById.mutate({ giveawayId });
          if (!existing && Date.parse(payload.endsAt!) <= Date.now()) {
            await progress({ status: 'FAILED', error: 'The end time passed before setup finished. No entries were accepted.' });
            continue;
          }
          if (!existing) await trpcNode.giveaway.create.mutate({ giveawayId, messageId: giveawayId,
            guildId: request.guildId, channelId, prize: payload.prize!, entryFee: payload.entryFee!,
            numOfWinners: payload.numOfWinners!, maxEntriesPerUser: payload.maxEntriesPerUser!,
            endsAt: new Date(payload.endsAt!), hostId: payload.hostId ?? '' });
          const message = await channel.messages.fetch(giveawayId);
          await message.edit({ content: '🎉Giveaway🎉', embeds: [new EmbedBuilder().setTitle(payload.prize!)
            .setDescription('Click Join to enter. Entry fee: ' + payload.entryFee + ' coins.\nEntries per person: ' + payload.maxEntriesPerUser +
              '\nWinners: ' + payload.numOfWinners + '\nEnds <t:' + Math.floor(Date.parse(payload.endsAt!) / 1000) + ':R>.')
            .setFooter({ text: marker }).setColor('#9096e6')], components: [new ActionRowBuilder<ButtonBuilder>().addComponents(
              new ButtonBuilder().setCustomId(giveawayId + '-Join').setLabel('Join').setStyle(ButtonStyle.Primary),
              new ButtonBuilder().setCustomId(giveawayId + '-Participants').setLabel('Participants').setStyle(ButtonStyle.Secondary))] });
        } else if (giveaway) {
          const original = await channel.messages.fetch(giveaway.messageId);
          await original.edit({ embeds: [new EmbedBuilder().setTitle(giveaway.prize).setColor('#9096e6')
            .setDescription('Winners: ' + (request.winners.map(id => '<@' + id + '>').join(' ') || 'No eligible participants.'))] });
        }
        await progress({ status: 'DONE', error: null });
      }
    } catch {
      try { await trpcNode.giveaway.noteRequestError.mutate({ id: request.id, error: 'Botlog could not confirm this giveaway action. Check channel permissions and its saved delivery status before creating another request.' }); }
      catch { /* Preserve the last confirmed phase when even the error update cannot be confirmed. */ }
      console.error('A queued giveaway action could not finish. Its saved delivery state will be checked again.');
    }
  }
}
