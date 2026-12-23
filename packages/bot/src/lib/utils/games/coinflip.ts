import { CommandInteraction, GuildMember, EmbedBuilder, TextChannel } from "discord.js";
import { trpcNode } from "../../../trpc";
import { GameLobby, gameResult } from '../../gameLobby';

export class CoinFlipGame {
  public async coinFlip(
    interaction: CommandInteraction,
    playerMap: Map<string, GuildMember>,
    bet: number,
    prediction: string,
    lobby?: GameLobby,
    coinEmoji = process.env.COIN_EMOJI ?? '',
  ) {
    const leader = interaction.member as GuildMember;
    const opponent = [...playerMap.values()].find(player => player.id !== leader.id);
    if (!opponent || !interaction.guildId || playerMap.size !== 2) return;

    const heads = Math.random() < 0.5;
    const headsPlayer = prediction === "heads" ? leader.id : opponent.id;
    const tailsPlayer = prediction === "heads" ? opponent.id : leader.id;
    const channel = interaction.channel as TextChannel;
    const result = await trpcNode.economyGame.settleWager.mutate({
      eventId: interaction.id, guildId: interaction.guildId, leaderId: leader.id,
      playerIds: [leader.id, opponent.id], loserId: heads ? tailsPlayer : headsPlayer, kind: "coinflip", bet,
    });
    if (result.status !== "settled") {
      const reason = result.status === "funds" ? "a player could no longer cover the bet" : "a player is on cooldown";
      const embed = gameResult('⌛ Coin Flip cancelled', `The coin flip was cancelled because ${reason}. No coins were moved.`, false);
      if (lobby) await lobby.finish(embed);
      else await channel.send({ embeds: [embed] });
      return;
    }

    const landed = result.loserId === tailsPlayer ? "heads" : "tails";
    const winner = result.shares[0]!;
    const amount = `${coinEmoji}${result.bet}`;
    const embed = new EmbedBuilder().setTitle('🪙 Coin Flip Results')
      .setDescription(`The coin landed on **${landed}**.\n\n<@${winner.id}> gained ${amount}.\n<@${result.loserId}> lost ${amount}.`)
      .setColor(leader.displayHexColor);
    if (lobby) await lobby.finish(embed);
    else await channel.send({ embeds: [embed] });
  }
}
