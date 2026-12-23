import { runGuildSlash, messageContext, type CommandContext } from '../../lib/commandContext';
import { ApplyOptions } from "@sapphire/decorators";
import {
  ApplicationCommandRegistry,
  Args,
  Command,
  CommandOptions,
} from "@sapphire/framework";
import { ChatInputCommandInteraction, Message, EmbedBuilder } from "discord.js";
import { trpcNode } from "../../trpc";

@ApplyOptions<CommandOptions>({
  name: "take-bank",
  description: "Take money from the server bank.",
  preconditions: ["inBotChannel", "userIsAdmin"],
})
export class TakeBankCommand extends Command {
  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    return runGuildSlash(interaction, source => this.execute(source, interaction.options.getInteger('amount', true)));
  }

  public override async messageRun(message: Message, args: Args) {
    return this.execute(messageContext(message), await args.pick("integer"));
  }

  private async execute(message: CommandContext, amount: number) {
    const coinEmoji = await trpcNode.setting.getByKey.mutate({
      key: "coinEmoji",
    });
    const greenColor = await trpcNode.setting.getByKey.mutate({
      key: "greenColor",
    });
    try {


      await trpcNode.guild.subtractFromBank.mutate({
        id: message!.guildId!,
        amount: amount,
      });

      const embed = new EmbedBuilder()
        .setAuthor({
          name: `${message.author.username}`,
          iconURL: message.author.displayAvatarURL(),
        })
        .setDescription(`✅ Took ${coinEmoji}${String(amount)} from the bank.`)
        .setTimestamp(message.createdAt)
        .setColor(`#${greenColor}`);
      return await message.reply({ embeds: [embed] });
    } catch (error) {
      throw new Error('Botlog could not confirm the bank adjustment. Check coin history before repeating it to avoid applying it twice.');
    }
  }

  public override registerApplicationCommands(
    registery: ApplicationCommandRegistry
  ): void {
    registery.registerChatInputCommand({
      name: this.name,
      description: this.description,
      options: [
        {
          "type": 4,
          "name": "amount",
          "description": "Coins to remove; signed amounts are supported.",
          "required": true,
          "min_value": -2147483647,
          "max_value": 2147483647
        }
      ],
    });
  }
}
