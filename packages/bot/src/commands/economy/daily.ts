import { ApplyOptions } from '@sapphire/decorators';
import { Command, type CommandOptions, type ApplicationCommandRegistry } from '@sapphire/framework';
import type { ChatInputCommandInteraction, Message } from 'discord.js';
import { trpcNode } from '../../trpc';

function description(result: Awaited<ReturnType<typeof trpcNode.user.claimDaily.mutate>>) {
  if (result.status === 'disabled') return 'Daily rewards are disabled. An administrator can enable them in Economy settings.';
  if (result.status === 'already_claimed') return 'You already claimed today’s reward. Claim again <t:' + Math.floor(result.nextClaimAt.getTime() / 1000) + ':R>.';
  return 'You claimed ' + result.amount + ' coins. Your balance is ' + result.balance + '. Rewards reset at midnight in Manila.';
}

@ApplyOptions<CommandOptions>({ name: 'daily', description: 'Claim your daily coin reward.', preconditions: ['GuildOnly', 'inBotChannel', 'isNotInmate'] })
export class DailyCommand extends Command {
  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    await interaction.deferReply({ ephemeral: true });
    return interaction.editReply(description(await trpcNode.user.claimDaily.mutate({ eventId: interaction.id,
      guildId: interaction.guildId!, userId: interaction.user.id, name: interaction.user.username })));
  }
  public override async messageRun(message: Message) {
    return message.reply(description(await trpcNode.user.claimDaily.mutate({ eventId: message.id,
      guildId: message.guildId!, userId: message.author.id, name: message.author.username })));
  }
  public override registerApplicationCommands(registry: ApplicationCommandRegistry) {
    registry.registerChatInputCommand({ name: this.name, description: this.description });
  }
}
