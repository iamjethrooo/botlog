import { ApplyOptions } from "@sapphire/decorators";
import {
  ApplicationCommandRegistry,
  Command,
  CommandOptions,
} from "@sapphire/framework";
import { ChatInputCommandInteraction } from "discord.js";
import { container } from "@sapphire/framework";
import { showQueue } from "../../lib/utils/music/queueDisplay";

@ApplyOptions<CommandOptions>({
  name: "queue",
  description: "Get a List of the Music Queue",
  preconditions: [
    "GuildOnly",
    "isCommandDisabled",
    "inVoiceChannel",
    "playerIsPlaying",
    "inPlayerVoiceChannel",
  ],
})
export class QueueCommand extends Command {
  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    const { client } = container;
    const queue = client.music.queues.get(interaction.guildId!);
    return showQueue(interaction, queue);
  }

  public override registerApplicationCommands(
    registry: ApplicationCommandRegistry
  ): void {
    registry.registerChatInputCommand({
      name: this.name,
      description: this.description,
    });
  }
}
