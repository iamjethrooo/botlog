import { ApplyOptions } from "@sapphire/decorators";
import {
  ApplicationCommandRegistry,
  Command,
  CommandOptions,
} from "@sapphire/framework";
import { ApplicationCommandOptionType, ChatInputCommandInteraction } from "discord.js";
import { container } from "@sapphire/framework";
import searchSong from "../../lib/utils/music/searchSong";
import { musicTests } from '../../lib/musicTest';

@ApplyOptions<CommandOptions>({
  name: "play",
  description: "Play any song or playlist from YouTube, Spotify and more!",
  preconditions: [
    "GuildOnly",
    "isCommandDisabled",
    "inVoiceChannel",
    "inPlayerVoiceChannel",
  ],
})
export class PlayCommand extends Command {
  public override async chatInputRun(
    interaction: ChatInputCommandInteraction
  ): Promise<any> {

    await interaction.deferReply();
    if (musicTests.has(interaction.guildId!)) return interaction.editReply('A short operator playback test is running. Try again when it finishes.');

    const { client } = container;

    const query = interaction.options.getString("query", true);

    const { music } = client;
    if (!music.ws.active || !music.ws.session)
      return interaction.editReply('Botlog is not connected to the audio server. Try again after it reconnects; contact an administrator if it stays offline.');

    const [message, tracks] = await searchSong(query, interaction.user);
    if (!tracks.length) return interaction.editReply({ content: message, allowedMentions: { parse: [] } });

    // Recheck voice state after a potentially slow playlist lookup.
    const voiceChannel = interaction.guild?.voiceStates?.cache?.get(
      interaction.user.id
    )?.channel!;
    if (!voiceChannel) return interaction.editReply('Join a voice channel before adding music.');

    let queue = music.queues.get(interaction.guildId!);
    await queue.setTextChannelID(interaction.channel!.id);

    if (!queue.player) {
      const player = queue.createPlayer();
      await player.voice.connect(voiceChannel.id, { deafened: true });
    }

    const ahead = (await queue.count()) + ((await queue.getCurrentTrack()) ? 1 : 0);
    await queue.add(tracks);

    const current = await queue.getCurrentTrack();
    if (!current) {
      if (!await queue.start()) return interaction.editReply('The tracks loaded, but playback could not start. Check the audio connection and try again.');
    } else {
      client.emit(
        "musicSongPlayMessage",
        interaction.channel,
        await queue.getCurrentTrack()
      );
    }

    return interaction.editReply({ content: `${message}\n${ahead ? `Added after ${ahead} existing track${ahead === 1 ? '' : 's'}.` : 'Starting playback.'} Use /queue to view the order.`,
      allowedMentions: { parse: [] } });
  }

  public override registerApplicationCommands(
    registry: ApplicationCommandRegistry
  ): void {
    registry.registerChatInputCommand({
      name: this.name,
      description: this.description,
      options: [
        {
          name: "query",
          description: "What song or playlist would you like to listen to?",
          type: ApplicationCommandOptionType.String,
          required: true,
        },
      ],
    });
  }
}
