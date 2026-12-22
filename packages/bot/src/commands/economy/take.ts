import { ApplyOptions } from '@sapphire/decorators';
import { Command, type CommandOptions, type ApplicationCommandRegistry, type Args } from '@sapphire/framework';
import { ApplicationCommandOptionType, type ChatInputCommandInteraction, type Message } from 'discord.js';
import { adjustStaffWallets, adjustmentSummary } from '../../lib/staffWallet';

@ApplyOptions<CommandOptions>({ name: 'take', description: 'Take coins from a user or role.', preconditions: ['GuildOnly', 'inBotChannel', 'userIsAdmin'] })
export class TakeCommand extends Command {
  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    await interaction.deferReply({ ephemeral: true });
    const user = interaction.options.getUser('user');
    const role = interaction.options.getRole('role');
    if (Boolean(user) === Boolean(role)) return interaction.editReply('Choose exactly one user or role.');
    const targets = user ? [user] : [...(await interaction.guild!.members.fetch()).filter(member => member.roles.cache.has(role!.id)).values()].map(member => member.user);
    const amount = -interaction.options.getInteger('amount', true);
    const result = await adjustStaffWallets(targets, amount, interaction.id, interaction.guildId!, interaction.user.id, Boolean(user));
    return interaction.editReply({ content: adjustmentSummary(result, amount).slice(0, 2000), allowedMentions: { parse: [] } });
  }
  public override async messageRun(message: Message, args: Args) {
    const amount = -(await args.pick('integer'));
    if (message.mentions.users.size + message.mentions.roles.size !== 1) return message.reply('Mention exactly one user or role.');
    const user = message.mentions.users.first();
    const role = message.mentions.roles.first();
    const targets = user ? [user] : [...(await message.guild!.members.fetch()).filter(member => member.roles.cache.has(role!.id)).values()].map(member => member.user);
    const result = await adjustStaffWallets(targets, amount, message.id, message.guildId!, message.author.id, Boolean(user));
    return message.reply({ content: adjustmentSummary(result, amount).slice(0, 2000), allowedMentions: { parse: [] } });
  }
  public override registerApplicationCommands(registry: ApplicationCommandRegistry) {
    registry.registerChatInputCommand({ name: this.name, description: this.description, options: [
      { type: ApplicationCommandOptionType.Integer, name: 'amount', description: 'Coins to remove; negative values reverse the adjustment.', required: true, min_value: -2147483647, max_value: 2147483647 },
      { type: ApplicationCommandOptionType.User, name: 'user', description: 'The member to update.' },
      { type: ApplicationCommandOptionType.Role, name: 'role', description: 'Update every member with this role.' },
    ] });
  }
}
