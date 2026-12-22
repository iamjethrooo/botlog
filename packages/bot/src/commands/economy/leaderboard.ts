import { ApplyOptions } from '@sapphire/decorators';
import { Command, type CommandOptions, type ApplicationCommandRegistry } from '@sapphire/framework';
import { PaginatedMessage, type AnyInteractableInteraction, type PaginatedMessageInteractionUnion } from '@sapphire/discord.js-utilities';
import { EmbedBuilder, type ChatInputCommandInteraction, type Message, type User } from 'discord.js';
import { trpcNode } from '../../trpc';
import { isStopping, trackCollector } from '../../lib/lifecycle';

class LeaderboardPagination extends PaginatedMessage {
  private busy = false;

  public override async resolvePagesOnRun(source: Message | AnyInteractableInteraction, user: User) {
    // Keep the original paginator's controls without fetching the entire leaderboard.
    await this.resolvePage(source, user, this.index);
  }

  protected override async handleCollect(user: User, channel: Message['channel'], interaction: PaginatedMessageInteractionUnion) {
    if (isStopping()) return;
    if (interaction.user.id !== user.id) return super.handleCollect(user, channel, interaction);
    if (this.busy) { await interaction.deferUpdate(); return; }
    this.busy = true;
    const previousIndex = this.index;
    try {
      await interaction.deferUpdate();
      await super.handleCollect(user, channel, interaction);
    } catch {
      this.index = previousIndex;
      await interaction.followUp({ content: 'Botlog could not load this page. Try the page control again shortly, or rerun the command.', ephemeral: true }).catch(() => {});
    } finally { this.busy = false; }
  }
}

function generateRandomName(): string {
  const adjectives: string[] = [
    "Anonymous",
    "Brave",
    "Clever",
    "Daring",
    "Eager",
    "Fierce",
    "Gentle",
    "Honest",
    "Intrepid",
    "Jolly",
    "Kind",
    "Loyal",
    "Mighty",
    "Nimble",
    "Optimistic",
    "Powerful",
    "Quick",
    "Resolute",
    "Steadfast",
    "True",
    "Valiant",
    "Wise",
    "Xenial",
    "Yielding",
    "Zealous",
  ];
  const nouns: string[] = [
    "Adventurer",
    "Bandit",
    "Champion",
    "Dragon",
    "Explorer",
    "Fighter",
    "Gladiator",
    "Hero",
    "Innovator",
    "Jester",
    "Knight",
    "Legend",
    "Maverick",
    "Ninja",
    "Outlaw",
    "Pirate",
    "Queen",
    "Ranger",
    "Samurai",
    "Traveler",
    "Unicorn",
    "Viking",
    "Warrior",
    "X-factor",
    "Yak",
    "Zookeeper",
  ];
  const adjectiveIndex = Math.floor(Math.random() * adjectives.length);
  const nounIndex = Math.floor(Math.random() * nouns.length);
  return `${adjectives[adjectiveIndex]} ${nouns[nounIndex]}`;
}

async function showLeaderboard(source: ChatInputCommandInteraction | Message, limit: number) {
  const user = 'user' in source ? source.user : source.author;
  const guild = source.guild!;
  if ('deferReply' in source && !source.deferred && !source.replied) await source.deferReply();
  const memberIds = [...guild.members.cache.keys()];
  const fetchPage = (page: number) => trpcNode.user.getGuildLeaderboardPage.mutate({ memberIds, userId: user.id, page, limit });
  const [firstPage, configuredCoin] = await Promise.all([
    fetchPage(0), trpcNode.setting.getByKey.mutate({ key: 'coinEmoji' }),
  ]);
  const coinEmoji = configuredCoin || '🪙';
  const display = new LeaderboardPagination({ embedFooterSeparator: '-' });
  const pageCount = Math.max(1, Math.ceil(firstPage.totalEntries / limit));
  for (let page = 0; page < pageCount; page++) {
    display.addPage(async () => {
      const result = page === 0 ? firstPage : await fetchPage(page);
      const embed = new EmbedBuilder().setColor('#FF0000')
        .setAuthor({ name: guild.name, iconURL: guild.iconURL() ?? undefined })
        .setFooter({ text: 'Your leaderboard rank: ' + (result.userRank ?? 'N/A') });
      const lines = result.entries.map(entry => '**' + entry.rank + '.** ' +
        (entry.hasFakeId ? '**' + generateRandomName() + '**' : '<@' + entry.discordId + '>') + '・' + coinEmoji + entry.cash);
      // Discord limits each field to 1024 characters; keep long emoji/mention rows intact.
      let value = '';
      for (const line of lines) {
        if (value && value.length + 1 + line.length > 1024) {
          embed.addFields({ name: embed.data.fields?.length ? '\u200b' : 'Leaderboard', value });
          value = '';
        }
        value += (value ? '\n' : '') + line;
      }
      embed.addFields({ name: embed.data.fields?.length ? '\u200b' : 'Leaderboard', value: value || 'Nothing to show yet.' });
      return { embeds: [embed], allowedMentions: { parse: [] } };
    });
  }
  await display.run(source, user);
  if (display.collector) trackCollector(display.collector);
  return display;
}
@ApplyOptions<CommandOptions>({ name: 'leaderboard', aliases: ['lb'], description: 'View the server leaderboard.', preconditions: ['GuildOnly', 'inBotChannel'] })
export class LeaderboardCommand extends Command {
  public override async chatInputRun(interaction: ChatInputCommandInteraction) { return showLeaderboard(interaction, 20); }
  public override async messageRun(message: Message) { return showLeaderboard(message, 15); }
  public override registerApplicationCommands(registry: ApplicationCommandRegistry) {
    registry.registerChatInputCommand({ name: this.name, description: this.description });
  }
}
