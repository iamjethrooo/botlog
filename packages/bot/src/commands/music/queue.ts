import { ApplyOptions } from "@sapphire/decorators";
import {
  ApplicationCommandRegistry,
  Command,
  CommandOptions,
} from "@sapphire/framework";
import { ChatInputCommandInteraction, escapeMarkdown } from "discord.js";
import { container } from "@sapphire/framework";
import { pagedList } from "../../lib/pagedList";
import type { Song } from "../../lib/utils/queue/Song";

function trackLink(track: Song): string {
  const title = escapeMarkdown(track.title.slice(0, 80));
  // Keep long metadata within Discord's embed limit and tolerate missing URLs.
  return /^https?:\/\/[^\s)]+$/.test(track.uri) && track.uri.length <= 150
    ? `[${title}](${track.uri})`
    : title;
}

@ApplyOptions<CommandOptions>({
  name: "queue",
  description: "Get a List of the Music Queue",
  preconditions: [
    "GuildOnly",
    "isCommandDisabled",
    "inVoiceChannel",
    "playerIsPlaying",
    "inPlayerVoiceChannel",
  ],
})
export class QueueCommand extends Command {
  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    const { client } = container;
    const queue = client.music.queues.get(interaction.guildId!);
    return pagedList(interaction, "Music Queue", async page => {
      const [current, tracks] = await Promise.all([
        queue.getCurrentTrack(),
        queue.tracks(),
      ]);
      const start = page * 10;
      const lines = tracks.slice(start, start + 10).map(
        (track, index) => `${start + index + 1}. ${trackLink(track)}`
      );
      if (current) lines.unshift(`Now playing: ${trackLink(current)}`);
      if (!tracks.length) lines.push("No upcoming tracks. Add a track with /play.");
      return { lines, hasMore: start + 10 < tracks.length, footer: `${tracks.length} upcoming tracks` };
    });
  }

  public override registerApplicationCommands(
    registry: ApplicationCommandRegistry
  ): void {
    registry.registerChatInputCommand({
      name: this.name,
      description: this.description,
    });
  }
}
