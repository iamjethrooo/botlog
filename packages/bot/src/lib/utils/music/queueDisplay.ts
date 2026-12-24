import { escapeMarkdown, type ButtonInteraction, type ChatInputCommandInteraction } from 'discord.js';
import { pagedList } from '../../pagedList';
import type { Song } from '../queue/Song';
import type { Queue } from '../queue/Queue';

function trackLink(track: Song): string {
  const title = escapeMarkdown(track.title.slice(0, 80));
  return /^https?:\/\/[^\s)]+$/.test(track.uri) && track.uri.length <= 150
    ? `[${title}](${track.uri})` : title;
}

export function showQueue(interaction: ChatInputCommandInteraction | ButtonInteraction, queue: Queue) {
  return pagedList(interaction, 'Music Queue', async page => {
    const [current, tracks, autoplay] = await Promise.all([
      queue.getCurrentTrack(), queue.tracks(), queue.getAutoplay(),
    ]);
    const start = page * 10;
    const lines = tracks.slice(start, start + 10).map((track, index) => `${start + index + 1}. ${trackLink(track)}`);
    if (current) lines.unshift(`${queue.paused ? 'Paused' : 'Now playing'}: ${trackLink(current)}`);
    if (!tracks.length) lines.push('No upcoming tracks. Add a track with /play.');
    return { lines, hasMore: start + 10 < tracks.length,
      footer: `${tracks.length} upcoming tracks · Autoplay ${autoplay ? 'on' : 'off'}` };
  });
}
