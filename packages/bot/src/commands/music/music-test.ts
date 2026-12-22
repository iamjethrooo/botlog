import { ApplyOptions } from "@sapphire/decorators";
import {
  Command,
  container,
  type CommandOptions,
  type ApplicationCommandRegistry,
} from "@sapphire/framework";
import {
  ApplicationCommandOptionType,
  type ChatInputCommandInteraction,
} from "discord.js";
import { musicTests } from "../../lib/musicTest";

@ApplyOptions<CommandOptions>({
  name: "music-test",
  description: "Test a short audio file in your voice channel.",
  preconditions: ["GuildOnly", "userIsAdmin"],
})
export class MusicTestCommand extends Command {
  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    await interaction.deferReply({ ephemeral: true });
    const guildId = interaction.guildId!;
    const music = container.client.music;
    const member = await interaction.guild!.members.fetch(interaction.user.id);
    const channel = member.voice.channel;
    if (!channel)
      return interaction.editReply(
        "Join the test voice channel first. Everyone in that channel may hear the sample."
      );
    const queue = music.queues.get(guildId);
    if (
      musicTests.has(guildId) ||
      music.players.has(guildId) ||
      (await queue.getCurrentTrack()) ||
      (await queue.tracks()).length
    )
      return interaction.editReply(
        "The music player or queue is in use. Run this test with an empty queue and disconnected player."
      );
    let url: URL;
    try { url = new URL(interaction.options.getString("url", true)); }
    catch { return interaction.editReply("Use a valid HTTPS URL for a short audio file."); }
    if (url.protocol !== "https:")
      return interaction.editReply(
        "Use an HTTPS URL for a non-streaming audio sample no longer than 10 seconds."
      );
    musicTests.add(guildId);
    let player: ReturnType<typeof music.players.create> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let started = false;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(Error("The playback test timed out.")),
          20000
        );
      });
      const task = async () => {
        const loaded = await music.loadTracks(url.href);
        if (
          loaded.loadType !== "TRACK_LOADED" ||
          loaded.tracks.length !== 1 ||
          loaded.tracks[0].info.isStream ||
          loaded.tracks[0].info.length <= 0 ||
          loaded.tracks[0].info.length > 10000
        )
          throw Error(
            "Use a single audio file between 1 millisecond and 10 seconds long."
          );
        if (music.players.has(guildId) || !musicTests.has(guildId))
          throw Error("The player changed before the test started.");
        player = music.players.create(guildId);
        const ended = new Promise<void>((resolve, reject) => {
          player!.once("trackStart", () => {
            started = true;
          });
          player!.once("trackEnd", (_track, reason) =>
            started && reason === 'finished'
              ? resolve()
              : reject(
                  Error("The sample did not finish normally.")
                )
          );
          player!.once("trackException", () =>
            reject(Error("The audio server could not play the sample."))
          );
          player!.once("trackStuck", () =>
            reject(Error("The audio server reported a stuck sample."))
          );
        });
        void ended.catch(() => {});
        await player.voice.connect(channel.id, { deafened: true });
        if (!musicTests.has(guildId) || music.players.resolve(guildId) !== player)
          throw Error("The test was cancelled.");
        await player.setVolume(20);
        if (!musicTests.has(guildId) || music.players.resolve(guildId) !== player)
          throw Error("The test was cancelled.");
        await player.play(loaded.tracks[0].track);
        await ended;
      };
      await Promise.race([task(), timeout]);
      return await interaction.editReply(
        "The audio server reported that the sample started and ended. Confirm you heard it in the voice channel; these events cannot verify your speakers."
      );
    } catch {
      return await interaction.editReply(
        started
          ? "The sample started, but completion could not be confirmed. Check the audio server and voice connection."
          : "Playback could not be confirmed. Check the sample URL, voice permissions, and audio server."
      );
    } finally {
      if (timer) clearTimeout(timer);
      if (player && music.players.resolve(guildId) === player) {
        try {
          await player.voice.disconnect();
        } catch {
          /* The player may already have disconnected. */
        }
        try { await music.players.destroy(guildId); }
        catch { container.client.logger.error("Playback test player cleanup failed."); }
      }
      musicTests.delete(guildId);
    }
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
          name: "url",
          description:
            "HTTPS URL of a short audio file you want to test (max 10 seconds).",
          required: true,
          max_length: 2000,
        },
      ],
    });
  }
}
