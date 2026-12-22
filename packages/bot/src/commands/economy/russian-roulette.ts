import { ApplyOptions } from '@sapphire/decorators';
import { Command, container, type ApplicationCommandRegistry, type Args, type CommandOptions } from '@sapphire/framework';
import type { ChatInputCommandInteraction, Guild, Message } from 'discord.js';
import { runGuildSlash, messageContext, type CommandContext } from '../../lib/commandContext';
import { GameLobby, GameLobbyError, findGameLobby, gameActionError, gameResult, requireGameMember, unconfirmedGame } from '../../lib/gameLobby';
import { revealRoulette } from '../../lib/rouletteReveal';
import { trpcNode } from '../../trpc';

async function eligible(guild: Guild, userId: string, channelId: string, bet: number) {
  await requireGameMember(guild, userId, channelId);
  const { user } = await trpcNode.user.getUserById.query({ id: userId });
  if (user!.cash < bet) throw new GameLobbyError('You do not have enough coins for this bet.');
}

async function startRoulette(lobby: GameLobby, bet: number, coinEmoji: string) {
  if (!lobby.begin()) return;
  const playerIds = lobby.playerIds;
  if (playerIds.length < 2) {
    await lobby.finish(gameResult('⌛ Game cancelled', 'There are not enough players. No coins were moved.', false));
    return;
  }
  container.client.rrActive = true;
  try { await lobby.edit(gameResult('🎲 Russian Roulette', 'Spinning the cylinder…')); }
  catch { lobby.close(); throw new GameLobbyError('Botlog could not update the game message, so the game could not proceed. No coins were moved.'); }
  const loserId = playerIds[Math.floor(Math.random() * playerIds.length)]!;
  let result;
  try {
    result = await trpcNode.economyGame.settleWager.mutate({ eventId: lobby.id, guildId: lobby.guild.id,
      leaderId: lobby.leaderId, kind: 'roulette', loserId, playerIds, bet });
  } catch {
    await unconfirmedGame(lobby);
    return;
  }
  if (result.status !== 'settled') {
    await lobby.finish(gameResult('⌛ Game cancelled', 'A player could no longer cover the bet. No coins were moved.', false));
    return;
  }
  // Payout is saved once; the reveal only edits the existing lobby message.
  await revealRoulette(lobby, result, coinEmoji);
}

@ApplyOptions<CommandOptions>({ name: 'russian-roulette', aliases: ['rr', 'russianroulette', 'roulette'],
  description: 'Start a game of Russian Roulette!', preconditions: ['inBotChannel', 'isNotInmate'] })
export class RussianRouletteCommand extends Command {
  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    return runGuildSlash(interaction, source => this.execute(source, interaction.options.getString('action') === 'create'
      ? String(interaction.options.getInteger('bet') ?? 0) : interaction.options.getString('action', true)), { silentSuccess: true });
  }

  public override async messageRun(message: Message, args: Args) {
    return this.execute(messageContext(message), await args.pick('string').catch(() => ''));
  }

  private async execute(source: CommandContext, argument: string) {
    if (!source.guild || source.guildId !== process.env.GUILD_ID) return source.reply("These games are only available in the bot's main server.");
    argument = argument.toLowerCase();
    const guild = source.guild;
    try {
      const existing = findGameLobby('roulette', guild.id);
      if (existing) {
        if (argument === 'join' || argument === 'start') return await existing.act(argument, source.author.id);
        return source.reply(`A roulette game is already active.${existing.url ? ' ' + existing.url : ''}`);
      }
      if (argument === 'join' || argument === 'start') throw new GameLobbyError('No roulette lobby is open. Create one first.');
      const bet = Number(argument);
      if (!argument || !Number.isInteger(bet) || bet <= 0) throw new GameLobbyError('Enter a positive whole-number bet.');
      const [min, max, wait, capacity, coinEmoji] = await Promise.all(
        ['rrMinBet', 'rrMaxBet', 'rrWaitingTime', 'rrMaxPlayers', 'coinEmoji'].map(key => trpcNode.setting.getByKey.mutate({ key })));
      if (bet < Number(min) || bet > Number(max)) throw new GameLobbyError(`Choose a bet between ${min} and ${max}.`);
      await eligible(guild, source.author.id, source.channelId, bet);
      const lobby: GameLobby = new GameLobby({ id: source.id, kind: 'roulette', guild, channelId: source.channelId, leaderId: source.author.id,
        waitSeconds: Number(wait), maxPlayers: Number(capacity), bet, coinEmoji: String(coinEmoji),
        action: async (action, userId) => {
          await eligible(guild, userId, source.channelId, bet);
          if (action === 'start') {
            if (userId !== lobby.leaderId) throw new GameLobbyError('Only the host can start early.');
            if (lobby.playerIds.length < 2) throw new GameLobbyError('This game requires at least 2 players.');
            await startRoulette(lobby, bet, String(coinEmoji));
            return;
          }
          lobby.addPlayer(userId);
          if (lobby.full) await startRoulette(lobby, bet, String(coinEmoji));
          else await lobby.refresh();
        },
        deadline: () => startRoulette(lobby, bet, String(coinEmoji)),
        closed: () => { container.client.rrActive = false; },
      });
      await lobby.publish(payload => source.send(payload));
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
          "description": "Create, join, or start a game.",
          "required": true,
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
          "type": 4,
          "name": "bet",
          "description": "Bet when creating a game.",
          "required": false,
          "min_value": -2147483647,
          "max_value": 2147483647
        }
      ],
    });
  }
}
