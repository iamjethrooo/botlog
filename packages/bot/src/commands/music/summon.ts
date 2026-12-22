import { ApplyOptions } from '@sapphire/decorators';
import {
  ApplicationCommandRegistry,
  Command,
  CommandOptions
} from '@sapphire/framework';
import type { CommandInteraction } from 'discord.js';
import { container } from '@sapphire/framework';
import { musicTests } from '../../lib/musicTest';

@ApplyOptions<CommandOptions>({
  name: 'summon',
  description: 'Summon the bot to your VC!',
  preconditions: [
    'GuildOnly',
    'isCommandDisabled',
    'inVoiceChannel',
    'inPlayerVoiceChannel'
  ]
})
export class SummonCommand extends Command {
  public override async chatInputRun(interaction: CommandInteraction): Promise<any> {
    await interaction.deferReply();
    if (musicTests.has(interaction.guildId!))
      return interaction.editReply('A short operator playback test is running. Try again when it finishes.');
    const { client } = container;
    const { music } = client;
    if (!music.ws.active || !music.ws.session)
      return interaction.editReply('Botlog is not connected to the audio server. Try again after it reconnects; contact an administrator if it stays offline.');

    // had a precondition make sure the user is infact in a voice channel
    const voiceChannel = interaction.guild?.voiceStates?.cache?.get(
      interaction.user.id
    )?.channel!;

    let queue = music.queues.get(interaction.guildId!);
    await queue.setTextChannelID(interaction.channel!.id);

    if (!queue.player) {
      const player = queue.createPlayer();
      await player.voice.connect(voiceChannel.id, { deafened: true });
    }
    return interaction.editReply(`Joining ${voiceChannel.name}.`);
  }

  public override registerApplicationCommands(
    registry: ApplicationCommandRegistry
  ): void {
    registry.registerChatInputCommand({
      name: this.name,
      description: this.description
    });
  }
}
