import { ApplyOptions } from "@sapphire/decorators";
import {
  ApplicationCommandRegistry,
  Command,
  CommandOptions,
} from "@sapphire/framework";
import {
  ApplicationCommandOptionType,
  ChatInputCommandInteraction,
  EmbedBuilder,
} from "discord.js";
import { container } from "@sapphire/framework";
import { GeniusLyrics } from "genius-discord-lyrics";
import { PaginatedMessage } from "@sapphire/discord.js-utilities";
import Logger from "../../lib/utils/logger";

const genius = new GeniusLyrics(process.env.GENIUS_API || "");

@ApplyOptions<CommandOptions>({
  name: "lyrics",
  description:
    "Get the lyrics of any song or the lyrics of the currently playing song!",
  preconditions: ["GuildOnly", "isCommandDisabled"],
})
export class LyricsCommand extends Command {
  public override async chatInputRun(
    interaction: ChatInputCommandInteraction
  ): Promise<any> {
    const { client } = container;
    let title = interaction.options.getString("title");

    const player = client.music.players.resolve(interaction.guild!.id);

    await interaction.deferReply();

    if (!title) {
      if (!player) {
        return await interaction.followUp(
          "Please provide a valid song name or start playing one and try again!"
        );
      }
      title = player.track?.info.title ?? null;
      if (!title) return interaction.followUp('There is no current track. Provide a song title.');
    }

    try {
      const lyrics = (await genius.fetchLyrics(title)) as string;
      const lyricsIndex = Math.round(lyrics.length / 4096) + 1;
      const paginatedLyrics = new PaginatedMessage({
        template: new EmbedBuilder()
          .setColor("#ff0000")
          .setTitle(title)
          .setFooter({
            text: "Provided by genius.com",
            iconURL:
              "https://assets.genius.com/images/apple-touch-icon.png?1652977688", // Genius Lyrics Icon
          }),
      });

      for (let i = 1; i <= lyricsIndex; ++i) {
        let b = i - 1;
        if (lyrics.trim().slice(b * 4096, i * 4096).length !== 0) {
          paginatedLyrics.addPageEmbed(
            new EmbedBuilder().setDescription(lyrics.slice(b * 4096, i * 4096))
          );
        }
      }

      await interaction.followUp("Lyrics generated");
      return paginatedLyrics.run(interaction);
    } catch (e) {
      Logger.error(e);
      return interaction.followUp(
        "Botlog could not retrieve lyrics. Check the song title or try again later."
      );
    }
  }

  public override registerApplicationCommands(
    registry: ApplicationCommandRegistry
  ): void {
    registry.registerChatInputCommand({
      name: this.name,
      description: this.description,
      options: [
        {
          name: "title",
          description: ":mag: What song lyrics would you like to get?",
          type: ApplicationCommandOptionType.String,
        },
      ],
    });
  }
}
