import { ApplyOptions } from "@sapphire/decorators";
import {
  Command,
  type ApplicationCommandRegistry,
  type CommandOptions,
} from "@sapphire/framework";
import type { ChatInputCommandInteraction } from "discord.js";
import { trpcNode } from "../../trpc";
import { roomButtons } from "../../lib/roomControls";

@ApplyOptions<CommandOptions>({
  name: "room",
  description: "Manage your temporary voice room.",
  preconditions: ["GuildOnly"],
})
export class RoomCommand extends Command {
  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    await interaction.deferReply({ ephemeral: true });
    const { tempChannel } = await trpcNode.hub.getTempChannel.query({
      guildId: interaction.guildId!,
      ownerId: interaction.user.id,
    });
    if (!tempChannel)
      return interaction.editReply(
        "You do not own a temporary room. Join the voice hub to create one."
      );
    return interaction.editReply({
      content: "Room controls. Join your room before making changes.",
      components: [roomButtons(tempChannel.id)],
    });
  }
  public override registerApplicationCommands(
    registry: ApplicationCommandRegistry
  ) {
    registry.registerChatInputCommand({
      name: this.name,
      description: this.description,
    });
  }
}
