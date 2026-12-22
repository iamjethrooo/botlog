import { externalError } from '@bbc-bot/node/userErrors.cjs';
import { ApplyOptions } from '@sapphire/decorators';
import {
  ApplicationCommandRegistry,
  Command,
  CommandOptions,
  Args
} from '@sapphire/framework';
import { ApplicationCommandOptionType, ChatInputCommandInteraction, EmbedBuilder, Message } from 'discord.js';
import axios from '../../lib/http';

@ApplyOptions<CommandOptions>({
  name: 'urban',
  description: 'Get definitions from urban dictonary',
  preconditions: ['GuildOnly']
})
export class UrbanCommand extends Command {
  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    await interaction.deferReply();
    const query = interaction.options.getString('query', true);
    axios
      .get(`https://api.urbandictionary.com/v0/define?term=${query}`)
      .then(async response => {
        if (!response.data.list?.length) return interaction.editReply('Urban Dictionary has no definition for that term. Try another spelling or phrase.');
        const definition: string = response.data.list[0].definition;
        const embed = new EmbedBuilder()
          .setColor('#BB7D61')
          .setAuthor({
            name: 'Urban Dictionary',
            url: 'https://urbandictionary.com',
            iconURL: 'https://i.imgur.com/vdoosDm.png'
          })
          .setDescription(definition)
          .setURL(response.data.list[0].permalink)
          .setTimestamp()
          .setFooter({
            text: 'Powered by UrbanDictionary'
          });
        return await interaction.editReply({ embeds: [embed] });
      })
      .catch(async error => {
        console.error('External command request failed.');
        return await interaction.editReply(externalError(error, 'Urban Dictionary').message);
      });
  }

  public override async messageRun(message: Message, args: Args) {
      const query = await args.rest('string');
      axios
        .get(`https://api.urbandictionary.com/v0/define?term=${query}`)
        .then(async response => {
          if (!response.data.list?.length) return message.reply('Urban Dictionary has no definition for that term. Try another spelling or phrase.');
        const definition: string = response.data.list[0].definition;
          const embed = new EmbedBuilder()
            .setColor('#BB7D61')
            .setAuthor({
              name: 'Urban Dictionary',
              url: 'https://urbandictionary.com',
              iconURL: 'https://i.imgur.com/vdoosDm.png'
            })
            .setDescription(definition)
            .setURL(response.data.list[0].permalink)
            .setTimestamp()
            .setFooter({
              text: 'Powered by UrbanDictionary'
            });
          return await message.reply({ embeds: [embed] });
        })
        .catch(async error => {
          console.error('External command request failed.');
          return await message.reply(externalError(error, 'Urban Dictionary').message);
        });
  }

  public override registerApplicationCommands(
    registery: ApplicationCommandRegistry
  ): void {
    registery.registerChatInputCommand({
      name: this.name,
      description: this.description,
      options: [
        {
          name: 'query',
          type: ApplicationCommandOptionType.String,
          description: 'What term do you want to look up?',
          required: true
        }
      ]
    });
  }
}
