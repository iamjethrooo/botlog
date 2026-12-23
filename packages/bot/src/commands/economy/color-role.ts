import { colors, colorVouchers } from '@bbc-bot/node/colorRoles.cjs';
import { ApplyOptions } from '@sapphire/decorators';
import { ApplicationCommandRegistry, Command, CommandOptions } from '@sapphire/framework';
import { ApplicationCommandOptionType, ChatInputCommandInteraction } from 'discord.js';
import { trpcNode } from '../../trpc';

@ApplyOptions<CommandOptions>({
  name: 'color-role',
  description: 'Claim a temporary color using your Discord roles.',
})
export class ColorRoleCommand extends Command {
  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    await interaction.deferReply();
    const guild = interaction.guild;
    const roleId = interaction.options.getString('color', true);
    if (!guild || guild.id !== process.env.GUILD_ID || !colors.some(color => color.value === roleId)) {
      return interaction.editReply('This color role is unavailable here.');
    }

    const voucher = interaction.options.getString('voucher', true);
    if (voucher !== 'Color Role' && voucher !== 'Color Role S') {
      return interaction.editReply('Choose Color Role or Color Role S.');
    }

    try {
      const roles = await guild.roles.fetch();
      const role = roles.get(roleId);
      if (!role?.editable) {
        return interaction.editReply('The bot cannot assign this color role. Ask a server admin to check its role permissions.');
      }
      const member = await guild.members.fetch({ user: interaction.user.id, force: true });
      if (!member.roles.cache.has(colorVouchers[voucher].roleId)) {
        return interaction.editReply(`You need the **${voucher}** Discord role to claim this color.`);
      }
      if (!roles.get(colorVouchers[voucher].roleId)?.editable) {
        return interaction.editReply('The bot cannot remove your qualifying role. Ask a server admin to check its role permissions.');
      }
      if (colors.some(color => member.roles.cache.has(color.value))) {
        return interaction.editReply('You already have a shop color role. You can claim a color after it is removed.');
      }

      const claim = await trpcNode.colorRole.redeem.mutate({
        id: interaction.id, guildId: guild.id, userDiscordId: member.id, roleId, voucher,
      });
      return interaction.editReply({
        content: `Claimed <@&${roleId}> with **${voucher}**. It expires <t:${Math.floor(claim.expiresAt.getTime() / 1000)}:R>.`,
        allowedMentions: { parse: [] },
      });
    } catch (error) {
      const failure = error as { data?: { code?: string }; message: string };
      if (failure.data?.code === 'BAD_REQUEST') return interaction.editReply(failure.message);
      console.error('Color role redemption could not be confirmed', error);
      return interaction.editReply('Could not confirm the claim. Check your Discord roles before trying again.');
    }
  }

  public override registerApplicationCommands(registry: ApplicationCommandRegistry) {
    registry.registerChatInputCommand({
      name: this.name,
      description: this.description,
      options: [
        {
          type: ApplicationCommandOptionType.String,
          name: 'color',
          description: 'Which color do you want?',
          required: true,
          choices: [...colors],
        },
        {
          type: ApplicationCommandOptionType.String,
          name: 'voucher',
          description: 'Which Discord role do you want to use?',
          required: true,
          choices: Object.entries(colorVouchers).map(([value, { days }]) => ({ name: `${value} (${days} days)`, value })),
        },
      ],
    });
  }
}
