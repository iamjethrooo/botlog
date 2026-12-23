import * as fs from 'fs';
import * as path from 'path';
import type { Client } from 'discord.js';

type Lobby = { id: string; kind: string; guildId: string; channelId: string; messageId?: string };
const gameNames: Record<string, string> = {
  coinflip: 'coin flip', heist: 'heist', holdup: 'holdup', roulette: 'roulette game',
};
function filename() {
  const directory = process.env.BOT_DATA_DIR || path.resolve(__dirname, '../../data');
  fs.mkdirSync(directory, { recursive: true });
  return path.join(directory, 'game-lobbies.json');
}
function read(): Lobby[] {
  const file = filename();
  if (!fs.existsSync(file)) return [];
  const rows: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(rows) || rows.some(row => !row || typeof row.id !== 'string' || typeof row.kind !== 'string' ||
    typeof row.guildId !== 'string' || typeof row.channelId !== 'string' ||
    (row.messageId !== undefined && typeof row.messageId !== 'string'))) throw Error('Invalid game lobby journal.');
  return rows as Lobby[];
}
function write(rows: Lobby[]) {
  const file = filename();
  fs.writeFileSync(file + '.tmp', JSON.stringify(rows), 'utf8');
  fs.renameSync(file + '.tmp', file);
}
export function rememberLobby(lobby: Lobby) {
  const rows = read();
  const index = rows.findIndex(row => row.id === lobby.id);
  if (index < 0) rows.push(lobby);
  else rows[index] = { ...rows[index]!, ...lobby };
  write(rows);
}
export function forgetLobby(id: string) { write(read().filter(row => row.id !== id)); }

export async function cancelInterruptedLobbies(client: Client) {
  for (const lobby of read()) {
    try {
      const channel = await client.channels.fetch(lobby.channelId);
      if (!channel?.isTextBased() || !('guildId' in channel) || channel.guildId !== lobby.guildId) continue;
      const content = `This ${gameNames[lobby.kind] ?? 'game'} was interrupted. The lobby is now closed. Ask staff if your balance changed unexpectedly.`;
      if (lobby.messageId) {
        try {
          const message = await channel.messages.fetch(lobby.messageId);
          await message.edit({ content, embeds: [], components: [], allowedMentions: { parse: [] } });
          forgetLobby(lobby.id);
          continue;
        } catch (error) {
          // A deleted lobby needs a replacement notice. Other failures retain the journal for review.
          if ((error as { code?: number }).code !== 10008) throw error;
        }
      }
      await channel.send({ content, nonce: lobby.id, enforceNonce: true, allowedMentions: { parse: [] } });
      forgetLobby(lobby.id);
    } catch {
      console.error('An interrupted game notice could not be delivered; its journal entry was retained.');
    }
  }
}
