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
  name: 'insult',
  description: 'Replies with a mean insult'
})
export class InsultCommand extends Command {
  public override async chatInputRun(interaction: CommandInteraction) {
    await interaction.deferReply();
    axios
      .get('https://evilinsult.com/generate_insult.php?lang=en&type=json')
      .then(async response => {
        const insult: string = response.data.insult;
        // const embed = new EmbedBuilder()
        //   .setColor('#E41032')
        //   .setAuthor({
        //     name: 'Evil Insult',
        //     url: 'https://evilinsult.com',
        //     iconURL: 'https://i.imgur.com/bOVpNAX.png'
        //   })
        //   .setDescription(insult)
        //   .setTimestamp()
        //   .setFooter({
        //     text: 'Powered by evilinsult.com'
        //   });
        // return await interaction.reply({ embeds: [embed] });
        return await interaction.editReply(`\`` + insult + `\``);
      })
      .catch(async error => {
        console.error('External command request failed.');
        return await interaction.editReply(
          externalError(error, 'insult').message
        );
      });
  }

  public override async messageRun(message: Message) {
    axios
      .get('https://evilinsult.com/generate_insult.php?lang=en&type=json')
      .then(async response => {
        const insult: string = response.data.insult;
        // const embed = new EmbedBuilder()
        //   .setColor('#E41032')
        //   .setAuthor({
        //     name: 'Evil Insult',
        //     url: 'https://evilinsult.com',
        //     iconURL: 'https://i.imgur.com/bOVpNAX.png'
        //   })
        //   .setDescription(insult)
        //   .setTimestamp()
        //   .setFooter({
        //     text: 'Powered by evilinsult.com'
        //   });
        // return await message.reply({ embeds: [embed] });
        return await message.reply(`\`` + insult + `\``);
      })
      .catch(async error => {
        console.error('External command request failed.');
        return await message.reply(
          externalError(error, 'insult').message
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
