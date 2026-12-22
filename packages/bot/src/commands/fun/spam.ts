import { ApplyOptions } from "@sapphire/decorators";
import {
  ApplicationCommandRegistry,
  Command,
  CommandOptions,
} from "@sapphire/framework";
import type { CommandInteraction, Message, TextChannel } from "discord.js";

import fetch from "node-fetch";

@ApplyOptions<CommandOptions>({
  name: "spam",
  description: "spamspamspamspamspamspamspam",
})
export class SpamCommand extends Command {
  public override async chatInputRun(interaction: CommandInteraction) {
    if (
      interaction.guildId == "669190303353143306" &&
      interaction.channelId != "682838969179832423"
    ) {
      return await interaction.reply({
        ephemeral: true,
        content: "You can't use that command here!",
      });
    }
    await interaction.deferReply({ ephemeral: true });
    return fetch("https://www.reddit.com/r/CopyPastas/new.json?sort=top", { ...({
      method: "GET",
    }), timeout: 8000, size: 2000000 })
      .then((res) => res.json())
      .then(async (json) => {
        const rand = Math.floor(Math.random() * json.data.dist);
        const split = splitMessage(json.data.children[rand].data.selftext);
        for (let s of split) {
          await (interaction.channel as TextChannel)!.send({ content: s, allowedMentions: { parse: [] } });
        }
        return interaction.editReply('Posted ' + split.length + ' message(s).');
      })
      .catch(() => {
        return interaction.editReply('Botlog could not confirm delivery of every requested message. Check this channel before repeating the command to avoid duplicates.');
      });
  }

  public override async messageRun(message: Message) {
    if (
      message.guildId == "669190303353143306" &&
      message.channel.id != "682838969179832423"
    ) {
      return;
    }
    return fetch("https://www.reddit.com/r/copypasta/new.json?sort=top", { ...({
      method: "GET",
    }), timeout: 8000, size: 2000000 })
      .then((res) => res.json())
      .then(async (json) => {
        const rand = Math.floor(Math.random() * json.data.dist);
        const split = splitMessage(json.data.children[rand].data.selftext);
        for (let s of split) {
          await (message.channel as TextChannel).send({ content: s, allowedMentions: { parse: [] } });
        }
        return;
      })
      .catch(() => {
        return message.reply('Botlog could not confirm delivery of every requested message. Check this channel before repeating the command to avoid duplicates.');
      });
  }

  public override registerApplicationCommands(
    registery: ApplicationCommandRegistry
  ): void {
    registery.registerChatInputCommand({
      name: this.name,
      description: this.description,
    });
  }
}

function splitMessage(str: String) {
  const MAX_LENGTH = 2000;
  const words = str.split(" ");
  const result: string[] = [];
  let currentLine = "";

  // Iterate through each word in the input string
  for (let i = 0; i < words.length; i++) {
    const word = words[i]; // Current word being processed

    if (currentLine.length + word.length + 1 <= MAX_LENGTH) {
      currentLine += (currentLine ? " " : "") + word;
    } else {
      if (currentLine) result.push(currentLine);
      currentLine = word;
      while (currentLine.length > MAX_LENGTH) {
        result.push(currentLine.slice(0, MAX_LENGTH));
        currentLine = currentLine.slice(MAX_LENGTH);
      }
    }
  }

  if (currentLine) {
    result.push(currentLine);
  }

  return result;
}
