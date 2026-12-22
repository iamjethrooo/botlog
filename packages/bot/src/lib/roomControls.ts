import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  type Client,
  type Interaction,
  type VoiceChannel,
} from "discord.js";
import { trpcNode } from "../trpc";

const ownerPermissions = {
  ManageChannels: true,
  MoveMembers: true,
  MuteMembers: true,
  DeafenMembers: true,
  Stream: true,
  Connect: true,
} as const;
export async function syncRoomOwnership(client: Client) {
  for (const room of await trpcNode.hub.pendingOwnership.query()) {
    try {
      const channel = await client.channels.fetch(room.id);
      if (
        channel?.type !== ChannelType.GuildVoice ||
        channel.guildId !== room.guildId
      )
        continue;
      await channel.permissionOverwrites.edit(
        room.ownerDiscordId,
        ownerPermissions
      );
      if (
        room.previousOwnerDiscordId &&
        room.previousOwnerDiscordId !== room.ownerDiscordId
      ) {
        await channel.permissionOverwrites.edit(room.previousOwnerDiscordId, {
          ManageChannels: null,
          MoveMembers: null,
          MuteMembers: null,
          DeafenMembers: null,
          Stream: null,
          Connect: null,
        });
      }
      await trpcNode.hub.finishOwnership.mutate({
        channelId: room.id,
        ownerId: room.ownerDiscordId,
      });
    } catch {
      console.error(
        "Room ownership permissions need another synchronization attempt."
      );
    }
  }
}

export async function transferRoom(
  channel: VoiceChannel,
  oldOwnerId: string,
  newOwnerId: string
) {
  if (
    !channel.members.has(newOwnerId) ||
    channel.members.get(newOwnerId)?.user.bot
  )
    throw Error("Choose a member currently in this room.");
  await trpcNode.hub.transferOwner.mutate({
    channelId: channel.id,
    expectedOwnerId: oldOwnerId,
    newOwnerId,
  });
  await syncRoomOwnership(channel.client);
  const { tempChannel } = await trpcNode.hub.getTempChannelById.query({
    channelId: channel.id,
  });
  return { pending: Boolean(tempChannel?.ownershipPending) };
}

export function roomButtons(channelId: string) {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    ...["rename", "lock", "unlock", "limit", "transfer"].map((action) =>
      new ButtonBuilder()
        .setCustomId("room:" + channelId + ":" + action)
        .setLabel(action[0].toUpperCase() + action.slice(1))
        .setStyle(ButtonStyle.Secondary)
    )
  );
}

export async function handleRoomControl(interaction: Interaction) {
  if (!interaction.isButton() && !interaction.isModalSubmit()) return false;
  const route = /^room:(\d{17,20}):(rename|lock|unlock|limit|transfer)$/.exec(
    interaction.customId
  );
  if (!route) return false;
  const [, channelId, action] = route;
  if (
    interaction.isButton() &&
    ["rename", "limit", "transfer"].includes(action)
  ) {
    const input = new TextInputBuilder()
      .setCustomId("value")
      .setLabel(
        action === "rename"
          ? "Room name"
          : action === "limit"
          ? "Member limit (0 means unlimited)"
          : "Discord ID of the new owner in this room"
      )
      .setStyle(TextInputStyle.Short)
      .setRequired(true)
      .setMaxLength(action === "rename" ? 80 : 20);
    await interaction.showModal(
      new ModalBuilder()
        .setCustomId(interaction.customId)
        .setTitle("Room " + action)
        .addComponents(
          new ActionRowBuilder<TextInputBuilder>().addComponents(input)
        )
    );
    return true;
  }
  await interaction.deferReply({ ephemeral: true });
  try {
    if (!interaction.inCachedGuild())
      throw Error("Use these controls in the server.");
    const { tempChannel: room } = await trpcNode.hub.getTempChannelById.query({
      channelId,
    });
    if (
      !room ||
      room.guildId !== interaction.guildId ||
      room.ownerId !== interaction.user.id
    )
      throw Error("Only the current room owner can use these controls.");
    if (room.ownershipPending)
      throw Error(
        "Ownership permissions are still being updated. Try again shortly."
      );
    const channel = await interaction.guild.channels.fetch(channelId);
    if (channel?.type !== ChannelType.GuildVoice)
      throw Error("This temporary room no longer exists.");
    if (!channel.members.has(interaction.user.id))
      throw Error("Join your room before using its controls.");
    const value = interaction.isModalSubmit()
      ? interaction.fields.getTextInputValue("value").trim()
      : "";
    if (action === "rename") {
      if (!value || value.length > 80)
        throw Error("Enter a room name between 1 and 80 characters.");
      await channel.setName(value);
    } else if (action === "limit") {
      if (!/^\d{1,2}$/.test(value) || Number(value) > 99)
        throw Error("Enter a whole number from 0 to 99.");
      await channel.setUserLimit(Number(value));
    } else if (action === "transfer") {
      if (!/^\d{17,20}$/.test(value))
        throw Error("Enter the Discord ID of a member in this room.");
      const result = await transferRoom(channel, room.ownerId, value);
      if (result.pending) {
        await interaction.editReply(
          "The new owner is saved. Discord permissions are still being synchronized; try /room again shortly."
        );
        return true;
      }
    } else
      await channel.permissionOverwrites.edit(channel.guild.id, {
        Connect: action === "unlock" ? null : false,
      });
    await interaction.editReply("Room " + action + " applied.");
  } catch (error) {
    const known =
      error instanceof Error &&
      !(error as { requestBody?: unknown }).requestBody;
    await interaction.editReply(
      known
        ? error.message.slice(0, 300)
        : "Botlog could not confirm the room change. Check its current settings before repeating the action."
    );
  }
  return true;
}
