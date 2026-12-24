import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js';
import type { Queue } from '../queue/Queue';
import Logger from '../logger';
import { NowPlayingEmbed } from './NowPlayingEmbed';

export async function playerControls(queue: Queue) {
  const autoplay = await queue.getAutoplay();
  return [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId('playPause').setLabel(queue.paused ? 'Resume' : 'Pause').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('next').setLabel('Skip').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('stop').setLabel('Stop & Leave').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId('volumeDown').setLabel('Volume −').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('volumeUp').setLabel('Volume +').setStyle(ButtonStyle.Secondary),
    ),
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId('queue').setLabel('View Queue').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('shuffle').setLabel('Shuffle').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('autoplay').setLabel(`Autoplay: ${autoplay ? 'On' : 'Off'}`)
        .setStyle(autoplay ? ButtonStyle.Success : ButtonStyle.Secondary),
    ),
  ];
}

export async function refreshPlayerControls(queue: Queue): Promise<void> {
  try {
    const [channel, id, current] = await Promise.all([queue.getTextChannel(), queue.getEmbed(), queue.getCurrentTrack()]);
    if (!channel || !id || !queue.player) return;
    const message = await channel.messages.fetch(id);
    const tracks = current ? await queue.tracks() : [];
    const embed = current ? await new NowPlayingEmbed(current, queue.player.adjustedPosition,
      current.length, queue.player.volume, tracks, tracks.at(-1), queue.paused,
      await queue.getAutoplay()).NowPlayingEmbed() : null;
    await message.edit({ components: await playerControls(queue), ...(embed ? { embeds: [embed] } : {}) });
  } catch {
    Logger.warn('Could not refresh the music controls.');
  }
}
