import { runGuildSlash, messageContext, type CommandContext } from '../../lib/commandContext';
import { ApplyOptions } from '@sapphire/decorators';
import {
  ApplicationCommandRegistry,
  Command,
  CommandOptions,
  container
} from '@sapphire/framework';
import type { ChatInputCommandInteraction, Message, TextChannel } from 'discord.js';

@ApplyOptions<CommandOptions>({
  name: 'change-avatar',
  description: 'Change the bot\'s avatar!',
  preconditions: ["inBotChannel", "userIsAdmin"]
})
export class ChangeAvatarCommand extends Command {
  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    return runGuildSlash(interaction, source => this.execute(source));
  }

  public override async messageRun(message: Message) {
    return this.execute(messageContext(message));
  }

  private async execute(message: CommandContext) {
    const { client } = container;
    let messageAttachment = message.attachments.size > 0 ? message.attachments.first()!.url : null
    if (messageAttachment) {
        await client.user!.setAvatar(messageAttachment);
        return (message.channel as TextChannel).send("Changed display picture!");
    }
    return message.reply('Attach an image to change the avatar.');
  }

  public override registerApplicationCommands(
    registery: ApplicationCommandRegistry
  ): void {
    registery.registerChatInputCommand({
      name: this.name,
      description: this.description,
      options: [
        {
          "type": 11,
          "name": "image",
          "description": "The new bot avatar image.",
          "required": true
        }
      ],});
  }
}
