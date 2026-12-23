import { runGuildSlash, messageContext, type CommandContext } from '../../lib/commandContext';
import { setTimeout } from '../../lib/lifecycle';
import { ApplyOptions } from "@sapphire/decorators";
import {
  ApplicationCommandRegistry,
  Command,
  CommandOptions,
  Args,
  container,
} from "@sapphire/framework";
import {
  DiscordAPIError,
  ChatInputCommandInteraction,
  EmbedBuilder,
  Message,
  TextChannel,
} from "discord.js";
import { trpcNode } from "../../trpc";

@ApplyOptions<CommandOptions>({
  name: "snipe",
  description: "Reveal the last deleted message in the channel.",
})
export class SnipeCommand extends Command {
  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    return runGuildSlash(interaction, source => this.execute(source, interaction.options.getInteger('index') ?? -1));
  }

  public override async messageRun(message: Message, args: Args) {
    return this.execute(messageContext(message), await args.pick("integer").catch(() => -1));
  }

  private async execute(message: CommandContext, index: number) {
    if (!message.guild) {
      return await message.reply(`You can't use this command in a DM!`);
    }

    const { client } = container;
    const sniped = client.snipes.get(message.channel.id);

    const single = index > 0;
    const selected = single ? sniped?.[index - 1] : sniped?.[0];
    if (!selected) {
      const reply = await message.reply("There's nothing to snipe!");
      setTimeout(() => reply.delete().catch(() => {}), 15000);
      return;
    }

    const description = single ? selected.content : sniped!.slice(0, 3)
      .map(entry => `**${entry.author}**: ${entry.content}`).join("\n");
    const embed = new EmbedBuilder().setDescription(description.slice(0, 4096) || "*(No text)*")
      .setColor(message.member!.displayHexColor);
    if (single) {
      embed.setAuthor({ name: selected.author.username, iconURL: selected.author.displayAvatarURL() })
        .setTimestamp(selected.createdAt);
      if (selected.channel instanceof TextChannel) embed.setFooter({ text: "#" + selected.channel.name });
    }
    const payload = { embeds: [embed.toJSON()], nonce: message.id, enforceNonce: true };
    const payment = { eventId: message.id, userId: message.author.id };
    const isAdmin = message.member!.permissions.has("Administrator");
    let deliveryId: string | null = null;
    if (!isAdmin) {
      try {
        const result = await trpcNode.economyPayment.chargeSnipe.mutate({ ...payment, single, guildId: message.guild.id, channelId: message.channelId });
        if (result.refunded) return message.reply("This snipe was refunded. Run the command again to retry.");
        if (!result.paid) return message.reply("You do not have enough coins to snipe.");
        deliveryId = result.deliveryId;
        if (deliveryId) await trpcNode.recovery.progress.mutate({ id: deliveryId, status: 'SENDING' });
      } catch (error) {
        console.error("Snipe payment could not be confirmed", error);
        return message.reply("Could not confirm payment. Check your balance before trying again.");
      }
    }

    try {
      const sent = await message.reply(payload);
      if (deliveryId) await trpcNode.recovery.progress.mutate({ id: deliveryId, status: 'DONE', messageId: sent.id });
      return sent;
    } catch (error) {
      // Explicit Discord rejections mean no message was delivered. An uncertain
      // result needs staff review before a refund or a second charge.
      if (!isAdmin && error instanceof DiscordAPIError && error.status >= 400 && error.status < 500 && error.status !== 429) {
        await trpcNode.economyPayment.refundSnipe.mutate(payment);
      } else if (deliveryId) {
        await trpcNode.recovery.progress.mutate({ id: deliveryId, status: 'UNCERTAIN', note: 'Check the channel before making a correction. This message will not be automatically resent.' }).catch(() => {});
      }
      throw error;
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
          "name": "index",
          "description": "Show a single deleted message by its position.",
          "min_value": 1
        }
      ],
    });
  }
}
