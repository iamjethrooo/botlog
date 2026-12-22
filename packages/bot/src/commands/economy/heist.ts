import { ApplyOptions } from '@sapphire/decorators';
import { Command, type ApplicationCommandRegistry, type Args, type CommandOptions } from '@sapphire/framework';
import type { ChatInputCommandInteraction, Guild, Message } from 'discord.js';
import { runGuildSlash, messageContext, type CommandContext } from '../../lib/commandContext';
import { GameLobby, GameLobbyError, findGameLobby, gameActionError, gameLines, gameResult, requireGameMember, unconfirmedGame } from '../../lib/gameLobby';
import { trpcNode } from '../../trpc';

const isChinese = process.env.CHINESE === 'true';

async function eligible(guild: Guild, userId: string, channelId: string) {
  await requireGameMember(guild, userId, channelId);
  const [player, cooldown] = await Promise.all([
    trpcNode.user.getUserById.query({ id: userId }), trpcNode.setting.getByKey.mutate({ key: 'heistCooldown' }),
  ]);
  const availableAt = Number(player.user!.lastHeistAt) + Number(cooldown) * 1000;
  if (Date.now() < availableAt) throw new GameLobbyError(isChinese
    ? `你可以在 <t:${Math.ceil(availableAt / 1000)}:R> 再次尝试银行抢劫。`
    : `You can attempt another bank heist <t:${Math.ceil(availableAt / 1000)}:R>.`);
}

async function startHeist(lobby: GameLobby, coinEmoji: string) {
  if (!lobby.begin()) return;
  const playerIds = lobby.playerIds;
  try { await lobby.edit(gameResult(isChinese ? '🏦 银行抢劫' : '🏦 Bank Heist', isChinese ? '正在撬开金库…' : 'Cracking the vault…')); }
  catch {
    lobby.close();
    throw new GameLobbyError(isChinese ? '无法更新游戏消息，金币未发生变动。' : 'Botlog could not update the game message, so the game could not proceed. No coins were moved.');
  }
  let result;
  try {
    result = await trpcNode.economyGame.settleHeist.mutate({ eventId: lobby.id, guildId: lobby.guild.id, leaderId: lobby.leaderId, playerIds });
  } catch {
    await unconfirmedGame(lobby);
    return;
  }
  let roleNotice = '';
  if (!result.success && result.jailTime > 0) {
    const assignments = await Promise.allSettled(result.shares.map(async ({ id }) => {
      if (!result.jailRoleId) throw new Error('Inmate role unavailable');
      const actionId = `jail:${lobby.id}:${id}`;
      if (!await trpcNode.recovery.jailEligible.query({ id: actionId })) return;
      const member = await lobby.guild.members.fetch(id);
      await member.roles.add(result.jailRoleId);
      if (!await trpcNode.recovery.jailEligible.query({ id: actionId }) &&
          !await trpcNode.recovery.jailRoleRequired.query({ id: actionId })) {
        try {
          await member.roles.remove(result.jailRoleId);
          if (await trpcNode.recovery.jailRoleRequired.query({ id: actionId })) await member.roles.add(result.jailRoleId);
        } catch (error) {
          await member.roles.add(result.jailRoleId).catch(() => {});
          throw error;
        }
      }
      await trpcNode.recovery.progress.mutate({ id: actionId, status: 'DONE' });
    }));
    if (assignments.some(assignment => assignment.status === 'rejected')) {
      roleNotice = isChinese ? '\n请联系管理员检查监禁身份组。' : '\nAsk staff to check the jail roles.';
    }
  }
  let description: string;
  if (result.success) {
    const outcome = isChinese ? `从银行共抢走了 ${coinEmoji}${result.total}。` : `A total of ${coinEmoji}${result.total} was stolen from the bank.`;
    const shares = result.shares.map(({ id, amount }) => isChinese ? `<@${id}> 获得 ${coinEmoji}${amount}。` : `<@${id}> gained ${coinEmoji}${amount}.`);
    description = `${outcome}\n\n${gameLines(shares, 3600)}`;
  } else {
    const outcome = isChinese ? '❌ 银行抢劫失败。' : '❌ The bank heist failed.';
    const caught = result.shares.map(({ id }) => isChinese ? `<@${id}> 被抓住了。` : `<@${id}> got caught.`);
    const jail = result.jailTime > 0
      ? (isChinese ? `监禁时间：${result.jailTime / 3600} 小时。` : `Jail time: ${result.jailTime / 3600} ${result.jailTime === 3600 ? 'hour' : 'hours'}.`)
      : (isChinese ? '无需监禁。' : 'No jail time.');
    description = `${outcome}\n\n${gameLines(caught, 3600)}\n\n${jail}${roleNotice}`;
  }
  try { await lobby.finish(gameResult(isChinese ? '🏦 银行抢劫结果' : '🏦 Bank Heist Results', description, result.success)); }
  catch { console.error('Recorded heist result could not be displayed.'); }
}

@ApplyOptions<CommandOptions>({ name: 'heist', description: 'Rob the server bank.', preconditions: ['inBotChannel', 'isNotInmate'] })
export class HeistCommand extends Command {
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
      const existing = findGameLobby('heist', guild.id);
      if (existing) {
        if (argument === 'join' || argument === 'start') return await existing.act(argument, source.author.id);
        const message = isChinese ? '已有银行抢劫正在等待或进行中。' : 'A bank heist lobby is already active.';
        return source.reply(message + (existing.url ? ' ' + existing.url : ''));
      }
      if (['join', 'start'].includes(argument)) return source.reply(isChinese ? '目前没有银行抢劫，请先创建队伍。' : 'There is no active heist lobby. Create one first.');
      await eligible(guild, source.author.id, source.channelId);
      const [wait, max, coinEmoji] = await Promise.all(['heistWaitingTime', 'heistMaxMembers', 'coinEmoji'].map(key => trpcNode.setting.getByKey.mutate({ key })));
      const lobby: GameLobby = new GameLobby({ id: source.id, kind: 'heist', guild, channelId: source.channelId, leaderId: source.author.id,
        waitSeconds: Number(wait), maxPlayers: Number(max),
        action: async (action, userId) => {
          await eligible(guild, userId, source.channelId);
          if (action === 'start') {
            if (userId !== lobby.leaderId) throw new GameLobbyError(isChinese ? '只有发起者可以提前开始。' : 'Only the host can start early.');
            await startHeist(lobby, String(coinEmoji));
            return;
          }
          lobby.addPlayer(userId);
          if (lobby.full) await startHeist(lobby, String(coinEmoji));
          else await lobby.refresh();
        },
        deadline: () => startHeist(lobby, String(coinEmoji)),
      });
      await lobby.publish(payload => source.send(payload));
      if (lobby.full) await startHeist(lobby, String(coinEmoji));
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
          "description": "Create, join, or start a heist.",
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
        }
      ],
    });
  }
}
