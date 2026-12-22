import { ApplyOptions } from '@sapphire/decorators';
import { Command, type CommandOptions, type ApplicationCommandRegistry } from '@sapphire/framework';
import type { ChatInputCommandInteraction, Message } from 'discord.js';
import { trpcNode } from '../../trpc';
import { pagedList } from '../../lib/pagedList';

async function showInventory(source: ChatInputCommandInteraction | Message) {
  const user = 'user' in source ? source.user : source.author;
  return pagedList(source, user.username + '’s inventory', async page => {
    const result = await trpcNode.inventory.getPageByUserId.query({ userId: user.id, page });
    return { lines: result.inventory.map(row => (row.item.emoji ?? '') + ' **' + row.item.name + ' × ' + row.amount + '**'), hasMore: result.hasMore };
  });
}
@ApplyOptions<CommandOptions>({ name: 'inventory', aliases: ['inv'], description: 'View your inventory.', preconditions: ['GuildOnly', 'inBotChannel'] })
export class InventoryCommand extends Command {
  public override async chatInputRun(interaction: ChatInputCommandInteraction) { return showInventory(interaction); }
  public override async messageRun(message: Message) { return showInventory(message); }
  public override registerApplicationCommands(registry: ApplicationCommandRegistry) {
    registry.registerChatInputCommand({ name: this.name, description: this.description });
  }
}
