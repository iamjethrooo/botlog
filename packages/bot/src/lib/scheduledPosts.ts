import { createHash } from "node:crypto";
import { DiscordAPIError, type Client } from "discord.js";
import { trpcNode } from "../trpc";

function discordRejected(error: unknown) {
  return error instanceof DiscordAPIError && error.status >= 400 &&
    error.status < 500 && error.status !== 429;
}

export async function deliverScheduledPosts(client: Client) {
  await trpcNode.schedule.prepareDue.mutate();
  for (const delivery of await trpcNode.schedule.pending.query()) {
    let mayHaveSent = delivery.status !== "PENDING";
    let invalidDestination = false;
    try {
      const post = delivery.schedule;
      if (post.guildId && post.guildId !== process.env.GUILD_ID) {
        invalidDestination = true;
        throw Error("Wrong community server.");
      }
      const destination =
        post.kind === "REMINDER"
          ? await (await client.users.fetch(post.ownerDiscordId)).createDM()
          : await client.channels.fetch(post.channelId!);
      if (!destination?.isTextBased() || !("send" in destination)) {
        invalidDestination = true;
        throw Error("Destination unavailable.");
      }
      if (
        post.kind === "ANNOUNCEMENT" &&
        (!("guildId" in destination) || destination.guildId !== post.guildId)
      ) {
        invalidDestination = true;
        throw Error("Destination does not belong to this server.");
      }
      const nonce = createHash("sha256")
        .update(delivery.id)
        .digest("hex")
        .slice(0, 24);
      let message;
      if (delivery.status === "PENDING") {
        if (
          !(await trpcNode.schedule.begin.mutate({ id: delivery.id })).claimed
        )
          continue;
        try {
          mayHaveSent = true;
          message = await destination.send({
            content: (post.title + "\n" + post.content).slice(0, 2000),
            nonce,
            enforceNonce: true,
            allowedMentions: { parse: [] },
          });
        } catch (error) {
          const rejected = discordRejected(error);
          await trpcNode.schedule.progress.mutate({
            id: delivery.id,
            status: rejected ? "FAILED" : "UNCERTAIN",
            error: rejected
              ? "Discord rejected delivery. Check destination permissions or DM settings."
              : "Delivery is uncertain. Check the destination before scheduling a replacement.",
          });
          continue;
        }
      } else {
        const recent = await destination.messages.fetch({ limit: 100 });
        message = recent.find(
          (candidate) =>
            candidate.author.id === client.user!.id &&
            String(candidate.nonce) === nonce
        );
        if (!message) {
          await trpcNode.schedule.progress.mutate({
            id: delivery.id,
            status: "UNCERTAIN",
            error:
              "Botlog could not confirm the original delivery in recent messages. Automatic resend has stopped to avoid duplicates. Check the destination before creating a replacement.",
          });
          continue;
        }
      }
      await trpcNode.schedule.progress.mutate({
        id: delivery.id,
        status: "SENT",
        messageId: message.id,
        error: null,
      });
    } catch (error) {
      // A lookup failure is safe to retry only before a send. Touching the saved
      // attempt also moves unavailable destinations behind other queued work.
      try {
        await trpcNode.schedule.progress.mutate({
          id: delivery.id,
          status: mayHaveSent ? "UNCERTAIN" :
            invalidDestination || discordRejected(error) ? "FAILED" : "PENDING",
          error: mayHaveSent
            ? "Botlog could not confirm delivery. Check the destination before scheduling a replacement to avoid duplicates."
            : invalidDestination || discordRejected(error)
            ? "The delivery destination is unavailable. Check that the channel or member still exists and that Botlog can access it."
            : "Botlog could not look up the destination. Delivery will be retried automatically.",
        });
      } catch { /* An unavailable API retains the last saved phase. */ }
      console.error(
        "A scheduled delivery could not finish. Its saved state was retained."
      );
    }
  }
}
