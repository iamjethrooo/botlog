import { externalError } from '@bbc-bot/node/userErrors.cjs';
import { ApplyOptions } from '@sapphire/decorators';
import {
  ApplicationCommandRegistry,
  Command,
  CommandOptions
} from '@sapphire/framework';
import type { CommandInteraction, Message } from 'discord.js';
import axios from '../../lib/http';
require('dotenv').config();

@ApplyOptions<CommandOptions>({
  name: 'gintama',
  description: 'Replies with a random gintama gif!'
})
export class GintamaCommand extends Command {
  public override async chatInputRun(interaction: CommandInteraction) {
    await interaction.deferReply();
    axios
      .get(`https://api.tenor.com/v1/random?key=${process.env.TENOR_API!}&q=gintama&limit=1`)
      .then(async response => {
        return await interaction.editReply({
          content: response.data.results[0].url
        });
      })
      .catch(async error => {
        console.error('External command request failed.');
        return await interaction.editReply(
          externalError(error, 'GIF').message
        );
      });
  }

  public override async messageRun(message: Message) {
    axios
      .get(`https://api.tenor.com/v1/random?key=${process.env.TENOR_API!}&q=gintama&limit=1`)
      .then(async response => {
        return await message.reply({
          content: response.data.results[0].url
        });
      })
      .catch(async error => {
        console.error('External command request failed.');
        return await message.reply(
          externalError(error, 'GIF').message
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
