import { ApplyOptions } from '@sapphire/decorators';
import { Command, container, type CommandOptions, type ApplicationCommandRegistry } from '@sapphire/framework';
import { ApplicationCommandOptionType, type ChatInputCommandInteraction } from 'discord.js';
import { refreshPlayerControls } from '../../lib/utils/music/playerControls';

@ApplyOptions<CommandOptions>({
  name: 'autoplay',
  description: 'Continue with related tracks when the queue finishes.',
  preconditions: ['GuildOnly', 'isCommandDisabled', 'inVoiceChannel', 'playerIsPlaying', 'inPlayerVoiceChannel'],
})
export class AutoplayCommand extends Command {
  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    await interaction.deferReply();
    const queue = container.client.music.queues.get(interaction.guildId!);
    const enabled = interaction.options.getBoolean('enabled', true);
    await queue.setAutoplay(enabled);
    await interaction.editReply(enabled
      ? 'Autoplay is on for this voice session. Related tracks will continue after your queue finishes.'
      : 'Autoplay is off. Playback will stop when your queue finishes; I will stay in voice.');
    await refreshPlayerControls(queue);
  }

  public override registerApplicationCommands(registry: ApplicationCommandRegistry): void {
    registry.registerChatInputCommand({ name: this.name, description: this.description,
      options: [{ name: 'enabled', description: 'Turn related-track autoplay on or off.',
        type: ApplicationCommandOptionType.Boolean, required: true }] });
  }
}
