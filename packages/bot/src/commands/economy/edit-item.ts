import { ApplyOptions } from '@sapphire/decorators';
import { Command, type CommandOptions, type ApplicationCommandRegistry } from '@sapphire/framework';
import { ApplicationCommandOptionType, type ChatInputCommandInteraction } from 'discord.js';
import { trpcNode } from '../../trpc';

@ApplyOptions<CommandOptions>({ name: 'edit-item', description: 'Edit a shop item by its ID.', preconditions: ['GuildOnly', 'userIsAdmin'] })
export class EditItemCommand extends Command {
  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    await interaction.deferReply({ ephemeral: true });
    const item = await trpcNode.item.update.mutate({
      id: interaction.options.getInteger('id', true),
      name: interaction.options.getString('name') ?? undefined,
      description: interaction.options.getString('description') ?? undefined,
      buyPrice: interaction.options.getInteger('price') ?? undefined,
      stock: interaction.options.getInteger('stock') ?? undefined,
    });
    return interaction.editReply('Saved item #' + item.id + ': ' + item.name + '.');
  }
  public override registerApplicationCommands(registry: ApplicationCommandRegistry) {
    registry.registerChatInputCommand({ name: this.name, description: this.description, options: [
      { type: ApplicationCommandOptionType.Integer, name: 'id', description: 'Shop item ID.', required: true, min_value: 1 },
      { type: ApplicationCommandOptionType.String, name: 'name', description: 'New display name.', max_length: 100 },
      { type: ApplicationCommandOptionType.String, name: 'description', description: 'New description.', max_length: 2000 },
      { type: ApplicationCommandOptionType.Integer, name: 'price', description: 'New price.', min_value: 0 },
      { type: ApplicationCommandOptionType.Integer, name: 'stock', description: 'New stock; negative means unlimited.' },
    ] });
  }
}
