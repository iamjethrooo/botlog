import { ApplyOptions } from '@sapphire/decorators';
import { Command, type ApplicationCommandRegistry, type CommandOptions } from '@sapphire/framework';
import { ApplicationCommandOptionType, type ChatInputCommandInteraction, type Guild, type GuildMember } from 'discord.js';
import { GameLobby, GameLobbyError, gameActionError, gameResult, requireGameMember, unconfirmedGame } from '../../lib/gameLobby';
import { CoinFlipGame } from '../../lib/utils/games/coinflip';
import { trpcNode } from '../../trpc';

export const playersInGame = new Map<string, GuildMember>();
const belowRequiredLevel = ['742226368213024839', '742226368091389983', '889470124422201364', '1079460013308919830'];

async function eligible(guild: Guild, userId: string, channelId: string, bet: number, commandId: string) {
  const member = await requireGameMember(guild, userId, channelId, commandId);
  if (belowRequiredLevel.some(role => member.roles.cache.has(role))) throw new GameLobbyError('You must be at least level 15 to play.');
  const [player, cooldown] = await Promise.all([
    trpcNode.user.getUserById.query({ id: userId }), trpcNode.setting.getByKey.mutate({ key: 'coinflipCooldown' }),
  ]);
  const availableAt = Number(player.user!.lastCoinFlipAt) + Number(cooldown) * 1000;
  if (Date.now() < availableAt) throw new GameLobbyError(`You can play again <t:${Math.ceil(availableAt / 1000)}:R>.`);
  if (player.user!.cash < bet) throw new GameLobbyError('You do not have enough coins for this bet.');
  return member;
}

@ApplyOptions<CommandOptions>({ name: 'games', description: 'Play a game with another person',
  preconditions: ['isCommandDisabled', 'inBotChannel', 'isNotInmate'] })
export class GamesCommand extends Command {
  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    if (!interaction.guild || interaction.guildId !== process.env.GUILD_ID) return interaction.reply({ content: "These games are only available in the bot's main server.", ephemeral: true });
    await interaction.deferReply();
    const guild = interaction.guild;
    let reserved = false;
    let lobby: GameLobby | undefined;
    try {
      const bet = interaction.options.getInteger('bet', true);
      if (bet < 0 || bet > 200) throw new GameLobbyError('Choose a bet between 0 and 200.');
      const prediction = interaction.options.getString('prediction', true);
      const member = await eligible(guild, interaction.user.id, interaction.channelId, bet, interaction.commandId);
      if (playersInGame.has(member.id)) throw new GameLobbyError('You are already playing a coin flip.');
      playersInGame.set(member.id, member);
      reserved = true;
      const coinEmoji = String(await trpcNode.setting.getByKey.mutate({ key: 'coinEmoji' }));
      const game: GameLobby = new GameLobby({ id: interaction.id, kind: 'coinflip', guild, channelId: interaction.channelId,
        leaderId: member.id, maxPlayers: 2, waitSeconds: 60, bet, coinEmoji, prediction,
        action: async (action, userId) => {
          if (action !== 'join') throw new GameLobbyError('A coin flip starts when an opponent joins.');
          const opponent = await eligible(guild, userId, interaction.channelId, bet, interaction.commandId);
          if (playersInGame.has(userId)) throw new GameLobbyError('You are already playing a coin flip.');
          game.addPlayer(userId);
          playersInGame.set(userId, opponent);
          if (!game.begin()) throw new GameLobbyError('This invitation has expired.');
          try {
            await game.edit(gameResult('🪙 Coin Flip', 'Flipping the coin…'));
          } catch {
            game.close();
            throw new GameLobbyError('Botlog could not update the game message, so the game could not proceed. No coins were moved.');
          }
          const players = new Map<string, GuildMember>(game.playerIds.map(id => [id, playersInGame.get(id)!]));
          try { await new CoinFlipGame().coinFlip(interaction, players, bet, prediction, game, coinEmoji); }
          catch { await unconfirmedGame(game); }
        },
        deadline: () => game.finish(gameResult('⌛ Invitation expired', 'No one accepted the invitation. No coins were moved.', false)),
        closed: () => { for (const id of game.playerIds) playersInGame.delete(id); },
      });
      lobby = game;
      await game.publish(payload => interaction.editReply(payload));
    } catch (error) {
      if (reserved && !lobby) playersInGame.delete(interaction.user.id);
      return interaction.editReply({ content: gameActionError(error), embeds: [], components: [] });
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
          type: ApplicationCommandOptionType.Subcommand,
          name: "coinflip",
          description: "Play a game of coin flip with another person.",
          options: [
            {
              type: ApplicationCommandOptionType.Integer,
              required: true,
              name: "bet",
              description: "How much do you want to bet?",
            },
            {
              type: ApplicationCommandOptionType.String,
              required: true,
              name: "prediction",
              description: "Which side do you think the coin will land on?",
              choices: [
                {
                  name: "Heads",
                  value: "heads",
                },
                {
                  name: "Tails",
                  value: "tails",
                },
              ],
            },
          ],
        },
      ],
    });
  }
}
