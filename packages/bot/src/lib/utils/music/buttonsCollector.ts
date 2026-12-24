import {
  ComponentType,
  type Message,
  type ButtonInteraction,
} from "discord.js";
import { container } from "@sapphire/framework";
import type { Queue } from "../queue/Queue";
import { NowPlayingEmbed } from "./NowPlayingEmbed";
import type { Song } from "../queue/Song";
import Logger from "../logger";
import { trackCollector, isStopping } from "../../lifecycle";
import { showQueue } from "./queueDisplay";
import { playerControls } from "./playerControls";

export default async function buttonsCollector(message: Message, _song: Song) {
  const { client } = container;

  const queue = client.music.queues.get(message.guildId!);
  const channel = await queue.getTextChannel();

  if (!channel) return;
  const player = queue.player;
  const collector = trackCollector(
    message.createMessageComponentCollector({
      componentType: ComponentType.Button,
    })
  );

  collector.on("collect", async (i: ButtonInteraction) => {
    if (isStopping()) return;
    try {
      if (!message.member?.voice.channel?.members.has(i.user.id)) {
        await i.reply({
          content: `:x: Only available to members in ${message.member?.voice.channel} <-- Click To Join`,
          ephemeral: true,
        });
        return;
      }

      if (queue.player !== player) {
        await i.reply({
          content:
            "These controls have expired. Use the current player message.",
          ephemeral: true,
        });
        return;
      }
      if (i.customId === "queue") {
        await i.deferReply({ ephemeral: true });
        await showQueue(i, queue);
        return;
      }
      await i.deferUpdate();
      if (i.customId === "autoplay") {
        await queue.setAutoplay(!(await queue.getAutoplay()));
      } else if (i.customId === "shuffle") {
        if ((await queue.count()) < 2) {
          await i.followUp({
            content: "Add at least two upcoming tracks to shuffle.",
            ephemeral: true,
          });
          return;
        }
        await queue.shuffleTracks();
        await i.followUp({
          content: "Shuffled the upcoming tracks.",
          ephemeral: true,
        });
      } else if (i.customId === "playPause") {
        if (queue.paused) {
          await queue.resume();
        } else {
          await queue.pause();
        }
      } else if (i.customId === "stop") {
        await queue.leave();
        return;
      } else if (i.customId === "next") {
        await queue.next({ skipped: true });
        return;
      } else if (i.customId === "volumeUp") {
        const currentVolume = await queue.getVolume();
        const volume = currentVolume + 10 > 200 ? 200 : currentVolume + 10;
        await queue.setVolume(volume);
      } else if (i.customId === "volumeDown") {
        const currentVolume = await queue.getVolume();
        const volume = currentVolume - 10 < 0 ? 0 : currentVolume - 10;
        await queue.setVolume(volume);
      }
      const current = await queue.getCurrentTrack();
      const components = await playerControls(queue);
      if (!current) {
        await i.editReply({ components });
        return;
      }
      const tracks = await queue.tracks();
      const NowPlaying = new NowPlayingEmbed(
        current,
        queue.player.adjustedPosition,
        queue.player.track?.info?.length ?? 0,
        queue.player.volume,
        tracks,
        tracks.at(-1),
        queue.player.paused,
        await queue.getAutoplay()
      );
      collector.empty();
      await i.editReply({
        embeds: [await NowPlaying.NowPlayingEmbed()],
        components,
      });
    } catch {
      Logger.warn("A music control could not complete.");
      const payload = {
        content:
          "This music control could not complete. Try the current player controls again.",
        ephemeral: true,
      };
      if (i.deferred || i.replied) await i.followUp(payload).catch(() => {});
      else await i.reply(payload).catch(() => {});
    }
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
  if (oldMessage)
    await oldMessage
      .delete()
      .catch((error) => Logger.error("Failed to Delete Old Message. " + error));
  // A replacement may have saved its own embed while the delete was in flight.
  if (isCurrent()) await queue.deleteEmbed();
}
