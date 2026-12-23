import {
  PaginatedMessage,
  PaginatedFieldMessageEmbed,
} from "@sapphire/discord.js-utilities";
import { ApplyOptions } from "@sapphire/decorators";
import {
  ApplicationCommandRegistry,
  Command,
  CommandOptions,
  container,
} from "@sapphire/framework";
import {
  ApplicationCommandOption,
  ApplicationCommandOptionType,
  AutocompleteInteraction,
  ChatInputCommandInteraction,
  EmbedBuilder,
  ApplicationCommandType,
  type ApplicationCommand,
} from "discord.js";

function helpCommands(interaction: AutocompleteInteraction | ChatInputCommandInteraction) {
  const commands = new Map<string, ApplicationCommand>();
  const applicationCommands = interaction.client.application?.commands.cache;
  // Guild registrations override same-name global commands, as in the dashboard.
  // Sapphire can also populate the application cache with guild-scoped commands.
  const caches = [
    applicationCommands?.filter(command => !command.guildId),
    applicationCommands?.filter(command => Boolean(interaction.guildId) && command.guildId === interaction.guildId),
    interaction.guild?.commands.cache,
  ];
  for (const cache of caches) {
    for (const command of cache?.values() ?? []) {
      if (command.type === ApplicationCommandType.ChatInput) commands.set(command.name, command);
    }
  }
  return [...commands.values()].sort((a, b) => a.name.localeCompare(b.name));
}

@ApplyOptions<CommandOptions>({
  name: "help",
  description: "Get the Command List or add a command-name to get more info.",
})
export class HelpCommand extends Command {
  public override autocompleteRun(interaction: AutocompleteInteraction) {
    const focusedOption = interaction.options.getFocused(true);
    const result = helpCommands(interaction)
      .filter((choice) =>
        choice.name.startsWith(focusedOption.value.toString().toLowerCase())
      )
      .map((choice) => ({ name: choice.name, value: choice.name }))
      .slice(0, 10);
    return interaction.respond(result);
  }

  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    const { client } = container;
    await interaction.deferReply();
    const query = interaction.options.getString("command-name")?.toLowerCase();
    const array: CommandInfo[] = [];

    const app = client.application;
    helpCommands(interaction).forEach((command) => {
      array.push({
        name: command.name,
        options: command.options,
        details: command.description,
      });
    });

    if (!array.length) return interaction.editReply('No slash commands are currently registered for this server.');

    const sortedList = array.sort((a, b) => {
      let fa = a.name.toLowerCase(),
        fb = b.name.toLowerCase();

      if (fa < fb) {
        return -1;
      }
      if (fa > fb) {
        return 1;
      }
      return 0;
    });

    if (!query) {
      let characters = 0;
      let page = 0;
      let message: string[] = [];
      const PaginatedEmbed = new PaginatedMessage();
      sortedList.forEach((command, index) => {
        characters += command.details.length + command.details.length;
        message.push(`> **/${command.name}** - ${command.details}\n`);

        if (characters > 1500 || index == sortedList.length - 1) {
          page++;
          characters = 0;
          PaginatedEmbed.addPageEmbed(
            new EmbedBuilder()
              .setTitle(`Command List - Page ${page}`)
              .setThumbnail(app?.iconURL()!)
              .setColor("#9096e6")
              .setAuthor({
                name: interaction.user.username + " - Help Command",
                iconURL: interaction.user.displayAvatarURL(),
              })
              .setDescription(message.toString().replaceAll(",> **/", "> **/"))
          );
          message = [];
        }
      });

      return PaginatedEmbed.run(interaction);
    } else {
      const commandMap = new Map();
      sortedList.reduce(
        (obj, command) => commandMap.set(command.name, command),
        {}
      );
      if (commandMap.has(query)) {
        const command: CommandInfo = commandMap.get(query);
        const optionsList: any[] = [];
        command.options.forEach((option) => {
          optionsList.push({
            name: option.name,
            description: option.description,
          });
        });
        const DetailedPagination = new PaginatedFieldMessageEmbed();

        const commandDetails = new EmbedBuilder()
          .setAuthor({
            name: interaction.user.username + " - Help Command",
            iconURL: interaction.user.displayAvatarURL(),
          })
          .setThumbnail(app?.iconURL()!)
          .setTitle(
            `${
              command.name.charAt(0).toUpperCase() +
              command.name.slice(1).toLowerCase()
            } - Details`
          )
          .setColor("#9096e6")
          .setDescription(`**Description**\n> ${command.details}`);

        if (!command.options.length)
          return await interaction.editReply({ embeds: [commandDetails] });

        DetailedPagination.setTemplate(commandDetails)
          .setTitleField("Options")
          .setItems(command.options)
          .formatItems(
            (option: any) => `**${option.name}**\n> ${option.description}`
          )
          .setItemsPerPage(5)
          .make();

        return DetailedPagination.run(interaction);
      } else await interaction.editReply(`:x: Command: **${query}** was not found`);
    }
    interface CommandInfo {
      name: string;
      options: ApplicationCommandOption[];
      details: string;
    }
    return;
  }

  public override registerApplicationCommands(
    registry: ApplicationCommandRegistry
  ): void {
    registry.registerChatInputCommand({
      name: this.name,
      description: this.description,

      options: [
        {
          type: ApplicationCommandOptionType.String,
          required: false,
          name: "command-name",
          description: "Which command would you like to know about?",
          autocomplete: true,
        },
      ],
    });
  }
}
