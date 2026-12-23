import { ApplyOptions } from "@sapphire/decorators";
import {
  ApplicationCommandRegistry,
  Args,
  Command,
  CommandOptions,
} from "@sapphire/framework";
import {
  Message,
  EmbedBuilder,
  GuildMember,
  ChatInputCommandInteraction,
  TextChannel,
} from "discord.js";
import { trpcNode } from "../../trpc";

async function bail(prisoner: GuildMember) {
  const embed = new EmbedBuilder().setAuthor({
    name: prisoner.user.username,
    iconURL: prisoner.user.displayAvatarURL(),
  });
  const [roleId, coinEmoji, greenColor, redColor] = await Promise.all([
    trpcNode.setting.getByKey.mutate({ key: "roleIdInmate" }),
    trpcNode.setting.getByKey.mutate({ key: "coinEmoji" }),
    trpcNode.setting.getByKey.mutate({ key: "greenColor" }),
    trpcNode.setting.getByKey.mutate({ key: "redColor" }),
  ]);
  const fail = (description: string) => embed.setDescription(description).setColor(`#${redColor}`);

  try {
    const role = roleId && await prisoner.guild.roles.fetch(roleId);
    if (!role || !role.editable) return fail("The bot cannot remove the inmate role. Ask a moderator for help.");
    const result = await trpcNode.economyPayment.payBail.mutate({
      userId: prisoner.id, guildId: prisoner.guild.id,
    });
    if (result.status === "funds") return fail("You do not have enough coins to make bail.");
    if (result.status === "missing") return fail("No jail sentence could be verified. Ask a moderator for help.");
    if (!result.deliveryId) return fail('A safe role release could not be recorded. Ask a moderator to check the inmate role configuration.');
    const superseded = result.status === 'paid'
      ? 'Your earlier bail payment is recorded, but a newer jail sentence is active.'
      : 'A newer jail sentence is active. Its inmate role has been preserved.';

    let removed = false;
    try {
      await trpcNode.recovery.progress.mutate({ id: result.deliveryId, status: 'SENDING' });
      if (await trpcNode.recovery.jailRoleRequired.query({ id: result.deliveryId })) {
        await prisoner.roles.add(role);
        await trpcNode.recovery.progress.mutate({ id: result.deliveryId, status: 'DONE', note: 'Release superseded by a newer jail sentence.' });
        return fail(superseded);
      }
      await prisoner.roles.remove(role);
      removed = true;
      if (await trpcNode.recovery.jailRoleRequired.query({ id: result.deliveryId })) {
        await prisoner.roles.add(role);
        await trpcNode.recovery.progress.mutate({ id: result.deliveryId, status: 'DONE', note: 'Newer jail sentence role restored after an overlapping release.' });
        return fail(superseded);
      }
      await trpcNode.recovery.progress.mutate({ id: result.deliveryId, status: 'DONE' });
    } catch (error) {
      if (removed) await prisoner.roles.add(role).catch(() => {});
      await trpcNode.recovery.progress.mutate({ id: result.deliveryId, status: 'UNCERTAIN', note: 'Release could not be confirmed. The inmate role may have been restored for safety.' }).catch(() => {});
      console.error("Bail role removal failed", error);
      return fail(result.status === "paid"
        ? "Your payment was recorded. Run bail again to retry your release without another charge."
        : "Your sentence has ended. Run bail again to retry removing the inmate role.");
    }
    return embed.setColor(`#${greenColor}`).setDescription(result.status === "paid"
      ? `You paid ${coinEmoji}${result.amount} and have been released from jail.`
      : "Your sentence has ended and you have been released from jail.");
  } catch (error) {
    console.error("Bail payment could not be confirmed", error);
    return fail("Could not confirm bail. Run bail again to check and complete your release.");
  }
}

@ApplyOptions<CommandOptions>({
  name: "bail",
  description: "Pay bail to get out of jail.",
  preconditions: ["inBotChannel", "isInmate"],
})
export class BailCommand extends Command {
  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    await interaction.deferReply();
    const embed = await bail((<GuildMember>interaction.member)!);
    return await interaction.editReply({ embeds: [embed] });
  }

  public override async messageRun(message: Message, args: Args) {
    const embed = await bail(message.member!);
    return await (message.channel as TextChannel).send({ embeds: [embed] });
  }

  public override registerApplicationCommands(
    registery: ApplicationCommandRegistry
  ): void {
    registery.registerChatInputCommand({
      name: this.name,
      description: this.description,
    });
  }
}
