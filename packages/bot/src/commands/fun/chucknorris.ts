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
  name: 'chucknorris',
  description: 'Get a satirical fact about Chuck Norris!'
})
export class ChuckNorrisCommand extends Command {
  public override async chatInputRun(interaction: CommandInteraction) {
    await interaction.deferReply();
    axios
      .get('https://api.chucknorris.io/jokes/random')
      .then(async response => {
        const embed = new EmbedBuilder()
          .setColor('#CD7232')
          .setAuthor({
            name: 'Chuck Norris',
          })
          .setDescription(response.data.value)
          .setTimestamp();
        return interaction.editReply({ embeds: [embed] });
      })
      .catch(async error => {
        console.error('External command request failed.');
        return await interaction.editReply(
          externalError(error, 'Chuck Norris joke').message
        );
      });
  }

  public override async messageRun(message: Message) {
    axios
      .get('https://api.chucknorris.io/jokes/random')
      .then(async response => {
        const embed = new EmbedBuilder()
          .setColor('#CD7232')
          .setAuthor({
            name: 'Chuck Norris',
          })
          .setDescription(response.data.value)
          .setTimestamp();
        return message.reply({ embeds: [embed] });
      })
      .catch(async error => {
        console.error('External command request failed.');
        return await message.reply(
          externalError(error, 'Chuck Norris joke').message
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
