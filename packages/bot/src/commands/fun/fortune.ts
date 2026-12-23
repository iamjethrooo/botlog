import { externalError } from '@bbc-bot/node/userErrors.cjs';
import { ApplyOptions } from '@sapphire/decorators';
import {
  ApplicationCommandRegistry,
  Command,
  CommandOptions
} from '@sapphire/framework';
import { CommandInteraction, EmbedBuilder, Message } from 'discord.js';
import axios from '../../lib/http';

@ApplyOptions<CommandOptions>({
  name: 'fortune',
  description: 'Replies with a fortune cookie tip!'
})
export class FortuneCommand extends Command {
  public override async chatInputRun(interaction: CommandInteraction) {
    await interaction.deferReply();
    axios
      .get('https://yerkee.com/api/fortune')
      .then(async response => {
        const tip: string = response.data.fortune;
        const embed = new EmbedBuilder()
          .setColor('#F4D190')
          .setAuthor({
            name: 'Fortune Coookie',
          })
          .setDescription(tip)
          .setTimestamp();
        return await interaction.editReply({ embeds: [embed] });
      })
      .catch(async error => {
        console.error('External command request failed.');
        return await interaction.editReply(
          externalError(error, 'fortune').message
        );
      });
  }

  public override async messageRun(message: Message) {
    axios
      .get('https://yerkee.com/api/fortune')
      .then(async response => {
        const tip: string = response.data.fortune;
        const embed = new EmbedBuilder()
          .setColor('#F4D190')
          .setAuthor({
            name: 'Fortune Coookie',
          })
          .setDescription(tip)
          .setTimestamp();
        return await message.reply({ embeds: [embed] });
      })
      .catch(async error => {
        console.error('External command request failed.');
        return await message.reply(
          externalError(error, 'fortune').message
        );
      });
  }

  public override registerApplicationCommands(
    registery: ApplicationCommandRegistry
  ): void {
    registery.registerChatInputCommand({
      name: this.name,
      description: this.description
    });
  }
}
