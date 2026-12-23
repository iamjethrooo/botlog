import { Time } from "@sapphire/time-utilities";
import type { Message, MessageComponentInteraction } from "discord.js";
import { container } from "@sapphire/framework";
import type { Queue } from "../queue/Queue";
import { NowPlayingEmbed } from "./NowPlayingEmbed";
import type { Song } from "../queue/Song";
import Logger from "../logger";
import { setTimeout, clearTimeout, trackCollector, isStopping } from '../../lifecycle';

export default async function buttonsCollector(message: Message, song: Song) {
  const { client } = container;

  const queue = client.music.queues.get(message.guildId!);
  const channel = await queue.getTextChannel();

  if (!channel) return;
  const collector = trackCollector(message.createMessageComponentCollector());
  const maxLimit = Time.Minute * 30;
  let timer: NodeJS.Timeout | undefined;

  collector.on("collect", async (i: MessageComponentInteraction) => {
    if (isStopping()) return;
    if (!message.member?.voice.channel?.members.has(i.user.id)) {
      await i.reply({
        content: `:x: Only available to members in ${message.member?.voice.channel} <-- Click To Join`,
        ephemeral: true,
      });
      return;
    }

    if (i.customId === "playPause") {
      if (queue.paused) {
        await queue.resume();
        clearTimeout(client.leaveTimers[queue.guildID]!);
      } else {
        client.leaveTimers[queue.guildID] = setTimeout(async () => {
          await channel.send(":zzz: Leaving due to inactivity");
          await queue.leave();
        }, maxLimit);
        await queue.pause();
      }

      const tracks = await queue.tracks();
      const NowPlaying = new NowPlayingEmbed(
        song,
        queue.player.adjustedPosition,
        queue.player.track?.info?.length ?? 0,
        queue.player.volume,
        tracks,
        tracks.at(-1),
        queue.player.paused
      );
      collector.empty();
      await i.update({
        embeds: [await NowPlaying.NowPlayingEmbed()],
      });
      return;
    }
    if (i.customId === "stop") {
      clearTimeout(timer);
      await queue.leave();
      return;
    }
    if (i.customId === "next") {
      clearTimeout(timer);
      await queue.next({ skipped: true });
      return;
    }
    if (i.customId === "volumeUp") {
      const currentVolume = await queue.getVolume();
      const volume = currentVolume + 10 > 200 ? 200 : currentVolume + 10;
      await queue.setVolume(volume);
      const tracks = await queue.tracks();
      const NowPlaying = new NowPlayingEmbed(
        song,
        queue.player.adjustedPosition,
        queue.player.track?.info?.length ?? 0,
        queue.player.volume,
        tracks,
        tracks.at(-1),
        queue.player.paused
      );
      collector.empty();
      await i.update({
        embeds: [await NowPlaying.NowPlayingEmbed()],
      });
      return;
    }
    if (i.customId === "volumeDown") {
      const currentVolume = await queue.getVolume();
      const volume = currentVolume - 10 < 0 ? 0 : currentVolume - 10;
      await queue.setVolume(volume);
      const tracks = await queue.tracks();
      const NowPlaying = new NowPlayingEmbed(
        song,
        queue.player.adjustedPosition,
        queue.player.track?.info?.length ?? 0,
        queue.player.volume,
        tracks,
        tracks.at(-1),
        queue.player.paused
      );
      collector.empty();
      await i.update({ embeds: [await NowPlaying.NowPlayingEmbed()] });
      return;
    }
    return;
  });

  collector.on("end", async () => {
    clearTimeout(timer);
  });

  return collector;
}

export async function deletePlayerEmbed(queue: Queue, isCurrent = () => true) {
  const embedID = await queue.getEmbed();
  if (!embedID || !isCurrent()) return;
  const channel = await queue.getTextChannel();
  if (!channel || !isCurrent()) return;
  const oldMessage = await channel.messages.fetch(embedID);
  if (!isCurrent()) return;
  if (oldMessage) await oldMessage.delete().catch(error =>
    Logger.error("Failed to Delete Old Message. " + error));
  // A replacement may have saved its own embed while the delete was in flight.
  if (isCurrent()) await queue.deleteEmbed();
}
