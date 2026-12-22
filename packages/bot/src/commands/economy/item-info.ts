import { ApplyOptions } from '@sapphire/decorators';
import { Command, type CommandOptions, type ApplicationCommandRegistry, type Args } from '@sapphire/framework';
import { ApplicationCommandOptionType, EmbedBuilder, type ChatInputCommandInteraction, type Message } from 'discord.js';
import { trpcNode } from '../../trpc';

async function itemInfo(id: number) {
  const { item } = await trpcNode.item.getItemById.query({ id });
  if (!item) return { content: 'That item does not exist.' };
  return { embeds: [new EmbedBuilder().setTitle((item.emoji ?? '') + ' ' + item.name).setColor('#9096e6')
    .setDescription(item.description || 'No description.').addFields(
      { name: 'ID', value: String(item.id), inline: true },
      { name: 'Price', value: String(item.buyPrice) + (item.percentage ? '% of your balance' : ' coins'), inline: true },
      { name: 'Stock', value: item.stock < 0 ? 'Unlimited' : String(item.stock), inline: true })] };
}
@ApplyOptions<CommandOptions>({ name: 'item-info', description: 'View shop item details by ID.', preconditions: ['inBotChannel'] })
export class ItemInfoCommand extends Command {
  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    await interaction.deferReply();
    return interaction.editReply(await itemInfo(interaction.options.getInteger('id', true)));
  }
  public override async messageRun(message: Message, args: Args) {
    return message.reply(await itemInfo(await args.pick('integer')));
  }
  public override registerApplicationCommands(registry: ApplicationCommandRegistry) {
    registry.registerChatInputCommand({ name: this.name, description: this.description, options: [
      { type: ApplicationCommandOptionType.Integer, name: 'id', description: 'Shop item ID.', required: true, min_value: 1 },
    ] });
  }
}
