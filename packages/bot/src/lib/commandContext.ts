import {
  Collection,
  type ChatInputCommandInteraction,
  type Message,
  type MessageCreateOptions,
  type MessagePayload,
  type User,
} from "discord.js";

// The gameplay handlers need these values, not a fabricated Discord Message.
export type CommandContext = Pick<
  Message,
  | "id"
  | "author"
  | "member"
  | "guild"
  | "guildId"
  | "channelId"
  | "channel"
  | "createdAt"
  | "attachments"
> & {
  mentions: { users: Collection<string, User> };
  reply: Message["reply"];
  send: (
    payload: string | MessagePayload | MessageCreateOptions
  ) => Promise<Message>;
  fetchReference: () => Promise<Message>;
  delete: () => Promise<unknown>;
};

export function messageContext(message: Message): CommandContext {
  return {
    id: message.id,
    author: message.author,
    member: message.member,
    guild: message.guild,
    guildId: message.guildId,
    channelId: message.channelId,
    channel: message.channel,
    createdAt: message.createdAt,
    attachments: message.attachments,
    mentions: message.mentions,
    reply: (payload) => message.reply(payload),
    fetchReference: () => message.fetchReference(),
    delete: () => message.delete(),
    send: (payload) => {
      if (!("send" in message.channel))
        throw Error("This channel cannot receive messages.");
      return message.channel.send(payload);
    },
  };
}

export async function runGuildSlash(
  interaction: ChatInputCommandInteraction,
  execute: (source: CommandContext) => Promise<unknown>,
  options: { silentSuccess?: boolean } = {}
) {
  await interaction.deferReply({ ephemeral: true });
  if (!interaction.inCachedGuild() || !interaction.channel)
    return interaction.editReply("Run this command in a server text channel.");
  const channel = interaction.channel;
  const member = await interaction.guild.members.fetch(interaction.user.id);
  const users = new Collection<string, User>();
  const victim = interaction.options.getUser("victim");
  if (victim) users.set(victim.id, victim);
  const attachment = interaction.options.getAttachment("image");
  const attachments = new Collection<string, NonNullable<typeof attachment>>();
  if (attachment) attachments.set(attachment.id, attachment);
  const source: CommandContext = {
    id: interaction.id,
    author: interaction.user,
    member,
    guild: interaction.guild,
    guildId: interaction.guildId,
    channelId: interaction.channelId,
    channel,
    createdAt: interaction.createdAt,
    attachments,
    mentions: { users },
    reply: (payload) => channel.send(payload),
    send: (payload) => channel.send(payload),
    fetchReference: async () => {
      const id = interaction.options.getString("message-id", true);
      if (!/^\d{17,20}$/.test(id))
        throw Error("Enter a Discord message ID from this channel.");
      return channel.messages.fetch(id);
    },
    // Slash commands have no invoking message to delete.
    delete: async () => {},
  };
  await execute(source);
  if (options.silentSuccess) return interaction.deleteReply();
  return interaction.editReply(
    "Command processed. Results are posted in this channel."
  );
}
