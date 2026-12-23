import { ApplyOptions } from '@sapphire/decorators';
import { Listener, type ListenerOptions } from '@sapphire/framework';
import type { Interaction } from 'discord.js';
import { handleGameLobbyButton } from '../lib/gameLobby';

@ApplyOptions<ListenerOptions>({ event: 'interactionCreate' })
export class GameLobbyInteraction extends Listener {
  public override async run(interaction: Interaction) {
    if (!interaction.isButton() || !interaction.customId.startsWith('game-lobby:')) return;
    try { await handleGameLobbyButton(interaction); }
    catch { console.error('Game lobby button could not be acknowledged.'); }
  }
}
