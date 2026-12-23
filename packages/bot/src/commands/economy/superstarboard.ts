import { runGuildSlash, messageContext, type CommandContext } from '../../lib/commandContext';
import { ApplyOptions } from "@sapphire/decorators";
import {
  ApplicationCommandRegistry,
  Command,
  CommandOptions,
  container,
} from "@sapphire/framework";
import {
  ChatInputCommandInteraction,
  DiscordAPIError,
  EmbedBuilder,
  Message,
  TextChannel,
} from "discord.js";
import { trpcNode } from "../../trpc";

@ApplyOptions<CommandOptions>({
  name: "superstarboard",
  aliases: ["superstar", "starboard"],
  description: "Sends a message to the starboard channel.",
})
export class SuperStarboardCommand extends Command {
  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    return runGuildSlash(interaction, source => this.execute(source));
  }

  public override async messageRun(message: Message) {
    return this.execute(messageContext(message));
  }

  private async execute(message: CommandContext) {
    if (!message.guild || !message.member) return message.reply('Use this command in a server.');
    const reference = await message.fetchReference();
    if (reference.guildId !== message.guildId) return message.reply('Choose a message in this server.');
    const destinationId = await trpcNode.setting.getByKey.mutate({ key: 'starboardChannelId' });
    if (!destinationId) return message.reply('Configure the starboard channel first. No coins were charged.');
    const destination = await container.client.channels.fetch(destinationId);
    if (!(destination instanceof TextChannel) || destination.guildId !== message.guildId) return message.reply('The starboard channel is unavailable. No coins were charged.');
    const payment = await trpcNode.economyPayment.prepareStarboard.mutate({ guildId: message.guildId!, userId: message.author.id,
      sourceMessageId: reference.id, sourceChannelId: reference.channelId, free: message.member.permissions.has('Administrator') });
    if (payment.status !== 'ready') return message.reply(payment.status === 'already' ? 'This message is already on the starboard.' : 'An earlier attempt exists. Check its delivery status in Coin recovery before trying another post.');
    if (payment.channelId !== destination.id) return message.reply('The destination changed. Ask staff to review this pending payment.');
    if (!(await trpcNode.economyPayment.beginStarboard.mutate({ id: payment.id })).claimed) return message.reply('This post already has a delivery attempt. Check Coin recovery.');
    const embed = new EmbedBuilder().setAuthor({ name: reference.author.username, iconURL: reference.author.displayAvatarURL() })
      .setDescription(reference.content.slice(0, 4096) || '(No text)').setTimestamp(reference.createdAt).setColor('#ffdd78')
      .addFields({ name: 'Source', value: reference.url });
    try {
      const sent = await destination.send({ embeds: [embed], nonce: reference.id, enforceNonce: true, allowedMentions: { parse: [] } });
      await trpcNode.recovery.progress.mutate({ id: payment.id, status: 'DONE', messageId: sent.id });
      return message.reply('The message was posted to the starboard.');
    } catch (error) {
      if (error instanceof DiscordAPIError && error.status >= 400 && error.status < 500 && error.status !== 429) {
        await trpcNode.economyPayment.refundStarboard.mutate({ id: payment.id });
        return message.reply('Discord rejected the post. Any saved fee was refunded.');
      }
      await trpcNode.recovery.progress.mutate({ id: payment.id, status: 'UNCERTAIN', note: 'Inspect the starboard channel before making a correction. This post will not be automatically resent.' }).catch(() => {});
      return message.reply('Botlog could not confirm the starboard post. Check the destination channel and Coin recovery before retrying to avoid a duplicate post or charge.');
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
          "type": 3,
          "name": "message-id",
          "description": "ID of the message in this channel.",
          "required": true
        }
      ],
    });
  }
}
