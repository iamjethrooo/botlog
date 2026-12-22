import { ApplyOptions } from "@sapphire/decorators";
import { Listener, ListenerOptions } from "@sapphire/framework";
import type { MessageReaction, User } from "discord.js";
import { trpcNode } from "../trpc";

@ApplyOptions<ListenerOptions>({
  event: "messageReactionAdd",
})
export class MessageReactionAddListener extends Listener {
  public override async run(
    messageReaction: MessageReaction,
    _user: User
  ): Promise<void> {
    if (messageReaction.partial) {
      try {
        await messageReaction.fetch();
      } catch (error) {
        console.error(
          `Something went wrong when fetching the message: ${error}`
        );
        return;
      }
    }
    const message = await messageReaction.message.fetch();
    if (!message.author) return;
    const stars = message.reactions.cache.get("⭐");
    if (!stars) return;
    await stars.users.fetch();
    const count = stars.users.cache.filter(voter => voter.id !== message.author.id).size;
    if (count < 6) return;

    await trpcNode.starboardMessage.award.mutate({
      guildId: message.guildId ?? undefined,
      messageId: message.id,
      channelId: message.channelId,
      userId: message.author.id,
    });
  }
}
