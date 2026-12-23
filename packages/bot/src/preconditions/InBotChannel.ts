import { ApplyOptions } from '@sapphire/decorators';
import { Precondition, type PreconditionOptions } from '@sapphire/framework';
import type { CommandInteraction, Message } from 'discord.js';
import { getServerRules } from '../lib/serverRules';

@ApplyOptions<PreconditionOptions>({ name: 'inBotChannel' })
export class inBotChannel extends Precondition {
  private async check(guildId: string | null, channelId: string | null) {
    if (!guildId) return this.ok();
    try {
      const rules = await getServerRules(guildId);
      return rules.restrictCommands && (!channelId || !rules.commandChannelIds.includes(channelId))
        ? this.error({ message: 'You cannot use this command in this channel.' }) : this.ok();
    } catch { return this.error({ message: 'Botlog could not load this server\'s command-channel rules. Try again shortly.' }); }
  }

  public override chatInputRun(interaction: CommandInteraction) {
    return this.check(interaction.guildId, interaction.channelId);
  }
  public override messageRun(message: Message) {
    return this.check(message.guildId, message.channelId);
  }
}

declare module '@sapphire/framework' {
  interface Preconditions { inBotChannel: never; }
}
