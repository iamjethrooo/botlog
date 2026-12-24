import type { Song } from "../queue/Song";
import { container } from "@sapphire/framework";
import type { Queue } from "../queue/Queue";
import {
  Message,
  EmbedBuilder,
} from "discord.js";
import buttonsCollector, { deletePlayerEmbed } from "./buttonsCollector";
import { playerControls } from './playerControls';

export async function embedButtons(
  embed: EmbedBuilder,
  queue: Queue,
  song: Song,
  message?: string
) {
  await deletePlayerEmbed(queue);

  const { client } = container;
  const controls = await playerControls(queue);

  const channel = await queue.getTextChannel();
  if (!channel) return;
  await channel
    .send({
      embeds: [embed],
      components: controls,
      content: message,
      allowedMentions: { parse: [] },
    })
    .then(async (message: Message) => {
      const queue = client.music.queues.get(message.guild!.id);
      await queue.setEmbed(message.id);

      if (queue.player) {
        await buttonsCollector(message, song);
      }
    });
  return;
}
