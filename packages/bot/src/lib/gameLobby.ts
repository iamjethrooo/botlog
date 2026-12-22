import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder,
  type ButtonInteraction, type Guild, type Message, type MessageCreateOptions,
} from 'discord.js';
import { trpcNode } from '../trpc';
import { getServerRules } from './serverRules';
import { rememberLobby, forgetLobby } from './gameLobbies';
import { clearTimeout, isStopping, setTimeout } from './lifecycle';

export type GameKind = 'coinflip' | 'heist' | 'holdup' | 'roulette';
export type LobbyAction = 'join' | 'start';
export class GameLobbyError extends Error {}

const active = new Map<string, GameLobby>();
const titles: Record<GameKind, string> = {
  coinflip: '🪙 Coin Flip', heist: '🏦 Bank Heist', holdup: '💰 Holdup', roulette: '🎲 Russian Roulette',
};

export function findGameLobby(kind: GameKind, guildId: string) {
  return [...active.values()].find(lobby => lobby.kind === kind && lobby.guild.id === guildId);
}

// Both command and button paths use current channel rules and Discord membership.
export async function requireGameMember(guild: Guild, userId: string, channelId: string, commandId?: string) {
  if (guild.id !== process.env.GUILD_ID) throw new GameLobbyError("These games are only available in the bot's main server.");
  const [member, rules, inmateRole] = await Promise.all([
    guild.members.fetch({ user: userId, force: true }), getServerRules(guild.id),
    trpcNode.setting.getByKey.mutate({ key: 'roleIdInmate' }),
  ]);
  if (member.user.bot) throw new GameLobbyError('Bots cannot join a game.');
  if (rules.restrictCommands && !rules.commandChannelIds.includes(channelId)) {
    throw new GameLobbyError('You cannot use this command in this channel.');
  }
  if (member.roles.cache.has(String(inmateRole))) throw new GameLobbyError('You cannot play while serving jail time.');
  if (commandId) {
    const { disabledCommands } = await trpcNode.command.getDisabledCommands.query({ guildId: guild.id });
    if (disabledCommands.includes(commandId)) throw new GameLobbyError('This command is disabled.');
  }
  return member;
}

export function gameActionError(error: unknown) {
  if (error instanceof GameLobbyError) return error.message;
  console.error('Game lobby action could not be completed.');
  return 'Botlog could not confirm the game action. Check the lobby and your balance before trying again.';
}

export function gameLines(lines: string[], limit = 3900) {
  let text = '';
  for (let index = 0; index < lines.length; index++) {
    const next = (text ? '\n' : '') + lines[index];
    if (text.length + next.length > limit - 40) return text + `\n… ${lines.length - index} more`;
    text += next;
  }
  return text;
}

type LobbyOptions = {
  id: string;
  kind: GameKind;
  guild: Guild;
  channelId: string;
  leaderId: string;
  maxPlayers: number;
  waitSeconds: number;
  bet?: number;
  coinEmoji?: string;
  victimId?: string;
  prediction?: string;
  action: (action: LobbyAction, userId: string) => Promise<void>;
  deadline: () => Promise<void>;
  closed?: () => void;
};

// Shared message/lobby mechanics only. Eligibility, start rules and settlement stay in each game.
export class GameLobby {
  readonly id: string;
  readonly kind: GameKind;
  readonly guild: Guild;
  readonly channelId: string;
  readonly leaderId: string;
  readonly deadlineAt: number;
  timer?: NodeJS.Timeout;
  private members: string[];
  private phase: 'opening' | 'waiting' | 'running' | 'closed' = 'opening';
  private message?: Message;
  private edits: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: LobbyOptions) {
    if (!Number.isInteger(options.maxPlayers) || options.maxPlayers < 1 ||
        !Number.isFinite(options.waitSeconds) || options.waitSeconds < 0 || options.waitSeconds * 1000 > 2147483647) {
      throw new GameLobbyError('This game is unavailable. Ask an admin to check its settings.');
    }
    if (active.has(options.id) || (options.kind !== 'coinflip' && findGameLobby(options.kind, options.guild.id))) {
      throw new GameLobbyError('A lobby for this game is already active.');
    }
    this.id = options.id;
    this.kind = options.kind;
    this.guild = options.guild;
    this.channelId = options.channelId;
    this.leaderId = options.leaderId;
    this.members = [this.leaderId];
    this.deadlineAt = Date.now() + options.waitSeconds * 1000;
    active.set(this.id, this);
  }

  get playerIds() { return [...this.members]; }
  get full() { return this.members.length >= this.options.maxPlayers; }
  get waiting() { return this.phase === 'waiting'; }
  get url() { return this.message?.url; }
  get messageId() { return this.message?.id; }
  // CHINESE historically applies to heist; other games retain their existing language.
  private get chinese() { return this.kind === 'heist' && process.env.CHINESE === 'true'; }

  private buttons() {
    const opposite = this.options.prediction === 'heads' ? 'tails' : 'heads';
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder()
      .setCustomId(`game-lobby:${this.id}:join`)
      .setLabel(this.kind === 'coinflip' ? `Take ${opposite}` : this.kind === 'roulette' ? 'Join game' : this.chinese ? '加入队伍' : 'Join crew')
      .setStyle(ButtonStyle.Success));
    // Discord displays the same buttons to everyone; the handler enforces host-only Start.
    if (this.kind !== 'coinflip') row.addComponents(new ButtonBuilder()
      .setCustomId(`game-lobby:${this.id}:start`)
      .setLabel(this.kind === 'roulette' ? 'Start game' : this.chinese ? '开始抢劫' : `Start ${this.kind}`).setStyle(ButtonStyle.Secondary));
    return [row];
  }

  private embed() {
    const embed = new EmbedBuilder().setTitle(this.chinese ? '🏦 银行抢劫' : titles[this.kind]).setColor({ coinflip: 0xd5a13d, heist: 0x349c73, holdup: 0x9967c9, roulette: 0xda665c }[this.kind]);
    if (this.options.bet !== undefined) embed.addFields({ name: 'Bet', value: `${this.options.coinEmoji ?? ''}${this.options.bet}`, inline: true });
    if (this.options.victimId) embed.addFields({ name: 'Target', value: `<@${this.options.victimId}>`, inline: true });
    embed.addFields({ name: this.kind === 'coinflip' ? 'Expires' : this.chinese ? '自动开始' : 'Auto-start', value: `<t:${Math.ceil(this.deadlineAt / 1000)}:R>`, inline: true });
    if (this.kind === 'coinflip') {
      const heads = this.options.prediction === 'heads';
      embed.addFields({ name: 'Heads', value: heads ? `<@${this.leaderId}>` : 'Open', inline: true },
        { name: 'Tails', value: heads ? 'Open' : `<@${this.leaderId}>`, inline: true });
    } else embed.addFields({ name: `${this.kind === 'roulette' ? 'Players' : this.chinese ? '队伍' : 'Crew'} · ${this.members.length}/${this.options.maxPlayers}`,
      value: gameLines(this.members.map((id, index) => `${index === 0 ? '👑 ' : ''}<@${id}>`), 1024) });
    return embed;
  }

  async publish(send: (payload: Pick<MessageCreateOptions, 'embeds' | 'components' | 'allowedMentions'>) => Promise<Message>) {
    try {
      rememberLobby({ id: this.id, kind: this.kind, guildId: this.guild.id, channelId: this.channelId });
      this.timer = setTimeout(() => this.expire(), Math.max(0, this.deadlineAt - Date.now()));
      this.message = await send({ embeds: [this.embed()], components: this.buttons(), allowedMentions: { parse: [] } });
      rememberLobby({ id: this.id, kind: this.kind, guildId: this.guild.id, channelId: this.channelId, messageId: this.message.id });
      this.phase = 'waiting';
      // If publishing outlasted the deadline, resolve only after the message exists.
      if (Date.now() >= this.deadlineAt) await this.expire();
    } catch (error) {
      if (this.message) await this.message.edit({ components: [] }).catch(() => {});
      this.close();
      throw error;
    }
  }

  private async expire() {
    if (!this.waiting) return;
    try { await this.options.deadline(); }
    catch { console.error('Game lobby deadline could not be completed.'); this.close(); }
  }

  addPlayer(id: string) {
    if (!this.waiting || Date.now() >= this.deadlineAt) throw new GameLobbyError(this.chinese ? '本次游戏已停止接受玩家加入。' : 'This lobby is no longer accepting players.');
    if (this.members.includes(id)) throw new GameLobbyError(this.chinese ? '你已经加入本次银行抢劫。' : 'You have already joined this game.');
    if (this.full) throw new GameLobbyError(this.chinese ? '队伍已满。' : 'This lobby is full.');
    this.members.push(id);
  }

  begin() {
    if (!this.waiting || isStopping()) return false;
    // Freeze joining before the first await, so timer, button and text starts cannot race.
    this.phase = 'running';
    clearTimeout(this.timer);
    return true;
  }

  async act(action: LobbyAction, userId: string) {
    if (!this.waiting || isStopping()) throw new GameLobbyError(this.chinese ? '你无法再加入或开始本次游戏。' : 'You can no longer join or start this game.');
    return this.options.action(action, userId);
  }

  refresh() { return this.edit(this.embed(), true); }

  edit(embed: EmbedBuilder, controls = false) {
    const payload = { embeds: [embed.toJSON()], components: controls ? this.buttons() : [], allowedMentions: { parse: [] } };
    const edit = this.edits.then(() => {
      if (isStopping()) throw new Error('Bot is stopping');
      if (!this.message) throw new Error('Game message is unavailable');
      return this.message.edit(payload);
    });
    // A delayed roster edit cannot overwrite a later running/result frame.
    this.edits = edit.catch(() => {});
    return edit;
  }

  async finish(embed: EmbedBuilder, confirmed = true) {
    this.phase = 'closed';
    clearTimeout(this.timer);
    try {
      await this.edit(embed);
      if (confirmed) forgetLobby(this.id);
    } finally { this.close(); }
  }

  close() {
    clearTimeout(this.timer);
    this.phase = 'closed';
    if (active.get(this.id) !== this) return;
    active.delete(this.id);
    this.options.closed?.();
  }
}

export async function handleGameLobbyButton(interaction: ButtonInteraction) {
  const route = /^game-lobby:(\d{17,20}):(join|start)$/.exec(interaction.customId);
  if (!route) return;
  // A duplicate delivery that cannot acknowledge never enters a game action.
  await interaction.deferUpdate();
  const lobby = active.get(route[1]!);
  if (!lobby || lobby.guild.id !== interaction.guildId || lobby.channelId !== interaction.channelId || lobby.messageId !== interaction.message.id) {
    await interaction.followUp({ content: 'This game lobby is closed.', ephemeral: true });
    return;
  }
  try {
    await lobby.act(route[2] as LobbyAction, interaction.user.id);
  } catch (error) { await interaction.followUp({ content: gameActionError(error), ephemeral: true }); }
}

export function gameResult(title: string, description: string, success = true) {
  return new EmbedBuilder().setTitle(title).setDescription(description).setColor(success ? 0x349c73 : 0xda665c);
}

export async function unconfirmedGame(lobby: GameLobby) {
  const chinese = lobby.kind === 'heist' && process.env.CHINESE === 'true';
  const title = chinese ? '⚠️ 结果尚未确认' : '⚠️ Result unconfirmed';
  const message = chinese ? '再次游戏前，请联系管理员确认本次结果。' : 'Ask staff to check this game before playing again.';
  try { await lobby.finish(gameResult(title, message, false), false); }
  catch { throw new GameLobbyError((chinese ? '结果尚未确认。' : 'Result unconfirmed. ') + message); }
}
