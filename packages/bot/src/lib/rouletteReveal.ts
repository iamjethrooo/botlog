import { GameLobby, gameLines, gameResult } from './gameLobby';
import { isStopping, setTimeout } from './lifecycle';

type WagerResult = {
  playerIds: string[];
  loserId: string;
  bet: number;
  shares: { id: string; amount: number }[];
};

export function getRouletteMessage(playerId: string, survived: boolean) {
  const winMessages = [
    `<@${playerId}> pulls the trigger... *click*! Lucky shot, <@${playerId}>!`,
    `<@${playerId}> pulls the trigger... *click*! Phew, that was a close one!`,
    `<@${playerId}> pulls the trigger... *click*! You got lucky, <@${playerId}>!`,
    `<@${playerId}> pulls the trigger... *click*! Looks like you're a survivor, <@${playerId}>!`,
    `<@${playerId}> pulls the trigger... *click*! Wow, that was a nail-biter, but you made it, <@${playerId}>!`,
  ];
  const loseMessages = [
    `<@${playerId}> pulls the trigger... *bang*! Oh no, <@${playerId}>... better luck next time.`,
    `<@${playerId}> pulls the trigger... *bang*! Sadly, <@${playerId}> didn't make it this time.`,
    `<@${playerId}> pulls the trigger... *bang*! It looks like luck wasn't on <@${playerId}>'s side.`,
    `<@${playerId}> pulls the trigger... *bang*! Better luck next time, <@${playerId}>... if there is one.`,
    `<@${playerId}> pulls the trigger... *bang*! The odds weren't in <@${playerId}>'s favor this time.`,
  ];
  const messages = survived ? winMessages : loseMessages;
  return messages[Math.floor(Math.random() * messages.length)]!;
}

export async function revealRoulette(lobby: GameLobby, result: WagerResult, coinEmoji: string) {
  const summary = gameResult('🎲 Russian Roulette Results', gameLines([
    ...result.shares.map(({ id, amount }) => `<@${id}> gained ${coinEmoji}${amount}.`),
    `<@${result.loserId}> lost ${coinEmoji}${result.bet}.`,
  ]));
  const finish = async () => {
    try { await lobby.finish(summary); }
    catch { console.error('Recorded roulette result could not be displayed.'); }
  };
  try { await lobby.edit(gameResult('🎲 Russian Roulette', 'Spinning the cylinder…')); }
  catch { await finish(); return; }

  function nextShot(index: number) {
    setTimeout(async () => {
      if (isStopping()) return;
      const id = result.playerIds[index]!;
      const shot = id === result.loserId;
      try {
        await lobby.edit(gameResult('🎲 Russian Roulette', getRouletteMessage(id, !shot), !shot));
      } catch {
        // The payout is already recorded. An edit failure must never reroll or charge again.
        await finish();
        return;
      }
      // Start the pause after Discord confirms the edit; slow edits cannot overlap or skip a shot.
      if (shot) setTimeout(finish, 1000);
      else nextShot(index + 1);
    }, 1000);
  }
  nextShot(0);
}
