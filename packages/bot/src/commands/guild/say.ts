import { ApplyOptions } from "@sapphire/decorators";
import {
  Command,
  type CommandOptions,
  type ApplicationCommandRegistry,
  type Args,
} from "@sapphire/framework";
import {
  ApplicationCommandOptionType,
  type ChatInputCommandInteraction,
  type Message,
} from "discord.js";
import {
  runGuildSlash,
  messageContext,
  type CommandContext,
} from "../../lib/commandContext";

@ApplyOptions<CommandOptions>({
  name: "say",
  description: "Post a message through the bot.",
  preconditions: ["GuildOnly", "userIsAdmin"],
})
export class SayCommand extends Command {
  private async post(source: CommandContext, content: string) {
    if (!content.trim() || content.length > 2000)
      return source.reply("Enter a message between 1 and 2,000 characters.");
    return source.send({ content, allowedMentions: { parse: [] } });
  }
  public override async messageRun(message: Message, args: Args) {
    return this.post(messageContext(message), await args.rest("string"));
  }
  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    return runGuildSlash(interaction, (source) =>
      this.post(source, interaction.options.getString("message", true))
    );
  }
  public override registerApplicationCommands(
    registry: ApplicationCommandRegistry
  ) {
    registry.registerChatInputCommand({
      name: this.name,
      description: this.description,
      defaultMemberPermissions: "8",
      options: [
        {
          type: ApplicationCommandOptionType.String,
          name: "message",
          description: "Message to post. Mentions will not ping.",
          required: true,
          max_length: 2000,
        },
      ],
    });
  }
}
