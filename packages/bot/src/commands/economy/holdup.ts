import { ApplyOptions } from '@sapphire/decorators';
import { Command, container, type ApplicationCommandRegistry, type Args, type CommandOptions } from '@sapphire/framework';
import type { ChatInputCommandInteraction, Guild, Message } from 'discord.js';
import { runGuildSlash, messageContext, type CommandContext } from '../../lib/commandContext';
import { GameLobby, GameLobbyError, findGameLobby, gameActionError, gameLines, gameResult, requireGameMember, unconfirmedGame } from '../../lib/gameLobby';
import { trpcNode } from '../../trpc';

async function eligible(guild: Guild, userId: string, channelId: string) {
  await requireGameMember(guild, userId, channelId);
  const [history, cooldown] = await Promise.all([
    trpcNode.holdupLog.getLastHoldup.query({ suspectId: userId }), trpcNode.setting.getByKey.mutate({ key: 'holdupCooldown' }),
  ]);
  const availableAt = Number(history.lastHoldup?.timestamp) + Number(cooldown) * 1000;
  if (Date.now() < availableAt) throw new GameLobbyError(`You can attempt another holdup <t:${Math.ceil(availableAt / 1000)}:R>.`);
}

async function startHoldup(lobby: GameLobby, victimId: string, coinEmoji: string) {
  if (!lobby.begin()) return;
  // Keep the existing shop/health signal tied to this waiting lobby only.
  const { client } = container;
  if (client.intervals.holdup === lobby.timer) { delete client.intervals.holdup; client.holdupVictim = ''; }
  const playerIds = lobby.playerIds;
  try { await lobby.edit(gameResult('💰 Holdup', 'Making a move…')); }
  catch { lobby.close(); throw new GameLobbyError('Botlog could not update the game message, so the game could not proceed. No coins were moved.'); }
  let result;
  try {
    result = await trpcNode.economyGame.settleHoldup.mutate({ eventId: lobby.id, guildId: lobby.guild.id, leaderId: lobby.leaderId, victimId, playerIds });
  } catch {
    await unconfirmedGame(lobby);
    return;
  }
  const outcome = result.success
    ? `A total of ${coinEmoji}${result.total} was stolen from <@${victimId}>.`
    : `The holdup failed. The crew paid <@${victimId}> ${coinEmoji}${result.total} in penalties.`;
  const changes = result.shares.map(({ id, amount }) => `<@${id}> ${result.success ? 'gained' : 'lost'} ${coinEmoji}${amount}.`);
  try { await lobby.finish(gameResult('💰 Holdup Results', `${outcome}\n\n${gameLines(changes, 3600)}`, result.success)); }
  catch { console.error('Recorded holdup result could not be displayed.'); }
}

@ApplyOptions<CommandOptions>({ name: 'holdup', description: 'Organize a holdup.', preconditions: ['inBotChannel', 'isNotInmate'] })
export class HoldupCommand extends Command {
  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    return runGuildSlash(interaction, source => this.execute(source,
      interaction.options.getString('action') === 'create' ? '' : interaction.options.getString('action') ?? ''), { silentSuccess: true });
  }

  public override async messageRun(message: Message, args: Args) {
    return this.execute(messageContext(message), await args.pick('string').catch(() => ''));
  }

  private async execute(source: CommandContext, argument: string) {
    if (!source.guild || source.guildId !== process.env.GUILD_ID) return source.reply("These games are only available in the bot's main server.");
    argument = argument.toLowerCase();
    const guild = source.guild;
    try {
      const existing = findGameLobby('holdup', guild.id);
      if (existing) {
        if (argument === 'join' || argument === 'start') return await existing.act(argument, source.author.id);
        return source.reply(`A holdup lobby is already active.${existing.url ? ' ' + existing.url : ''}`);
      }
      if (['join', 'start'].includes(argument)) return source.reply('There is no active holdup lobby. Create one with a target first.');
      await eligible(guild, source.author.id, source.channelId);
      const victimId = source.mentions.users.first()?.id;
      if (!victimId || victimId === source.author.id) throw new GameLobbyError('Choose another member to target.');
      const { lastTimeHeldup } = await trpcNode.holdupLog.getLastTimeHeldup.query({ victimId });
      const protectedUntil = Number(lastTimeHeldup?.timestamp) + 12 * 60 * 60 * 1000;
      if (Date.now() < protectedUntil) throw new GameLobbyError(`This member was held up recently. Try again <t:${Math.ceil(protectedUntil / 1000)}:R>.`);
      const [wait, max, coinEmoji] = await Promise.all(['holdupWaitingTime', 'holdupMaxMembers', 'coinEmoji'].map(key => trpcNode.setting.getByKey.mutate({ key })));
      const { client } = container;
      const lobby: GameLobby = new GameLobby({ id: source.id, kind: 'holdup', guild, channelId: source.channelId, leaderId: source.author.id,
        waitSeconds: Number(wait), maxPlayers: Number(max), victimId,
        action: async (action, userId) => {
          await eligible(guild, userId, source.channelId);
          if (action === 'start') {
            if (userId !== lobby.leaderId) throw new GameLobbyError('Only the host can start early.');
            await startHoldup(lobby, victimId, String(coinEmoji));
            return;
          }
          if (userId === victimId) throw new GameLobbyError('You cannot join a holdup against yourself.');
          lobby.addPlayer(userId);
          if (lobby.full) await startHoldup(lobby, victimId, String(coinEmoji));
          else await lobby.refresh();
        },
        deadline: () => startHoldup(lobby, victimId, String(coinEmoji)),
        closed: () => { if (client.intervals.holdup === lobby.timer) { delete client.intervals.holdup; client.holdupVictim = ''; } },
      });
      const publishing = lobby.publish(payload => source.send(payload));
      client.intervals.holdup = lobby.timer!;
      client.holdupVictim = victimId;
      try { await publishing; }
      catch (error) {
        if (client.intervals.holdup === lobby.timer) { delete client.intervals.holdup; client.holdupVictim = ''; }
        throw error;
      }
      if (lobby.full) await startHoldup(lobby, victimId, String(coinEmoji));
    } catch (error) { return source.reply(gameActionError(error)); }
    return;
  }

  public override registerApplicationCommands(
    registery: ApplicationCommandRegistry
  ): void {
    registery.registerChatInputCommand({
      name: this.name,
      description: this.description,
      options: [
        {
          "type": 3,
          "name": "action",
          "description": "Create, join, or start a holdup.",
          "required": false,
          "choices": [
            {
              "name": "create",
              "value": "create"
            },
            {
              "name": "join",
              "value": "join"
            },
            {
              "name": "start",
              "value": "start"
            }
          ]
        },
        {
          "type": 6,
          "name": "victim",
          "description": "Member to target when creating a holdup."
        }
      ],
    });
  }
}
