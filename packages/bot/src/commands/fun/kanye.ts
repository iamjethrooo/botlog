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
  name: 'kanye',
  description: 'Replies with a random Kanye quote'
})
export class KanyeCommand extends Command {
  public override async chatInputRun(interaction: CommandInteraction) {
    await interaction.deferReply();
    axios
      .get('https://api.kanye.rest/?format=json')
      .then(async response => {
        const quote: string = response.data.quote;
        const embed = new EmbedBuilder()
          .setColor('#F4D190')
          .setAuthor({
            name: 'Kanye West',
          })
          .setDescription(quote)
          .setTimestamp();
        return await interaction.editReply({ embeds: [embed] });
      })
      .catch(async error => {
        console.error('External command request failed.');
        return await interaction.editReply(
          externalError(error, 'Kanye quote').message
        );
      });
  }

  public override async messageRun(message: Message) {
    axios
      .get('https://api.kanye.rest/?format=json')
      .then(async response => {
        const quote: string = response.data.quote;
        const embed = new EmbedBuilder()
          .setColor('#F4D190')
          .setAuthor({
            name: 'Kanye West',
          })
          .setDescription(quote)
          .setTimestamp();
        return await message.reply({ embeds: [embed] });
      })
      .catch(async error => {
        console.error('External command request failed.');
        return await message.reply(
          externalError(error, 'Kanye quote').message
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
