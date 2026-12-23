import { externalError } from '@bbc-bot/node/userErrors.cjs';
import { ApplyOptions } from '@sapphire/decorators';
import {
  ApplicationCommandRegistry,
  Command,
  CommandOptions
} from '@sapphire/framework';
import { CommandInteraction, Message } from 'discord.js';
import axios from '../../lib/http';

@ApplyOptions<CommandOptions>({
  name: 'motivation',
  aliases: ['motivate'],
  description: 'Replies with a motivational quote!'
})
export class MotivationCommand extends Command {
  public override async chatInputRun(interaction: CommandInteraction) {
    await interaction.deferReply();
    axios
      .get('https://type.fit/api/quotes')
      .then(async response => {
        const quotes = response.data;

        const randomQuote = quotes[Math.floor(Math.random() * quotes.length)];

        // const embed = new EmbedBuilder()
        //   .setColor('#FFD77A')
        //   .setAuthor({
        //     name: 'Motivational Quote',
        //   })
        //   .setDescription(`*"${randomQuote.text}*"\n\n-${randomQuote.author}`)
        //   .setTimestamp();
        // return await interaction.reply({ embeds: [embed] });
        return await interaction.editReply(`*"${randomQuote.text}*"\n\n-${randomQuote.author}`);
      })
      .catch(async error => {
        console.error('External command request failed.');
        return await interaction.editReply(
          externalError(error, 'motivational quote').message
        );
      });
  }

  public override async messageRun(message: Message) {
    axios
      .get('https://type.fit/api/quotes')
      .then(async response => {
        const quotes = response.data;

        const randomQuote = quotes[Math.floor(Math.random() * quotes.length)];

        // const embed = new EmbedBuilder()
        //   .setColor('#FFD77A')
        //   .setAuthor({
        //     name: 'Motivational Quote',
        //   })
        //   .setDescription(`*"${randomQuote.text}*"\n\n-${randomQuote.author}`)
        //   .setTimestamp();
        // return await message.reply({ embeds: [embed] });
        return await message.reply(`*"${randomQuote.text}*"\n\n-${randomQuote.author}`);
      })
      .catch(async error => {
        console.error('External command request failed.');
        return await message.reply(
          externalError(error, 'motivational quote').message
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
