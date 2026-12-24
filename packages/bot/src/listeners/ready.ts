import { ApplyOptions } from "@sapphire/decorators";
import { Listener, ListenerOptions, container } from "@sapphire/framework";
import { Events, type Client, type GuildMember, type TextChannel } from "discord.js";
import { trpcNode } from "../trpc";
import { completeGiveaway } from "../lib/giveawayCompletion";
import { giveawayChannel } from "../lib/giveawayLocation";

import { sendScheduledTopic } from '../lib/topicDelivery';
import { setInterval } from '../lib/lifecycle';
import { processGiveawayRequests } from '../lib/giveawayRequests';
import { cancelInterruptedLobbies } from '../lib/gameLobbies';
import { deliverScheduledPosts } from '../lib/scheduledPosts';
import { syncRoomOwnership } from '../lib/roomControls';
import { processRecoveryActions } from '../lib/recoveryActions';
import { checkOperatorHealth } from '../lib/healthMonitor';
import { processColorRoleClaims } from '../lib/colorRoleClaims';
import { runWorker } from '../lib/workerHealth';

const retryDelay = 30_000;

@ApplyOptions<ListenerOptions>({
  once: true,
  event: Events.ClientReady,
})
export class ReadyListener extends Listener {
  public override async run(client: Client) {
    const extendedClient = container.client;
    const { username, id } = client.user!;
    console.log(`Successfully logged in as ${username} (${id})`);

    // Fetch specified guild
    const guild = await client.guilds.fetch(String(process.env.GUILD_ID));
    console.log("Fetched guild");
    await guild.members.fetch({ withPresences: true });
    console.log("Fetched presences");
    await guild.roles.fetch();
    console.log("Fetched roles");
    await cancelInterruptedLobbies(client);

    let roleIdInmate = await trpcNode.setting.getByKey.mutate({
      key: "roleIdInmate",
    });
    console.log(`Fetched Inmate ID: ${roleIdInmate}`);

    // Keep releasing members on previously observed roles during a settings change.
    const inmateRoleIds = new Set(roleIdInmate ? [roleIdInmate] : []);
    const loadRecordedJailRoles = async () => {
      for (const roleId of await trpcNode.recovery.jailRoles.query({ guildId: guild.id, roleIds: [...guild.roles.cache.keys()] })) {
        inmateRoleIds.add(roleId);
      }
    };
    await loadRecordedJailRoles();
    let nextInmateRoleRefresh = Date.now() + retryDelay;
    const inmateChecks = new Map<string, { at: number }>();
    client.on("guildMemberUpdate", (oldMember, member) => {
      if (member.guild.id === guild.id && [...inmateRoleIds].some(roleId =>
          oldMember.roles.cache.has(roleId) !== member.roles.cache.has(roleId))) {
        inmateChecks.delete(member.id);
      }
    });

    let nextTopicCheck = 0;
    //await guild.members.fetch();
    //console.log("Fetched guild members");

    for (const giveaway of await trpcNode.giveaway.getActive.query()) {
      if (!extendedClient.activeGiveaways.has(giveaway.giveawayId)) {
        const endsAt = Number(giveaway.endsAtTimestamp);
        extendedClient.activeGiveaways.set(giveaway.giveawayId, Number.isSafeInteger(endsAt) ? endsAt : 0);
      }
    }

    let processingColorRoles = false;
    setInterval(async () => {
      if (processingColorRoles) return;
      processingColorRoles = true;
      try {
        await runWorker('color_roles', () => processColorRoleClaims(guild));
      } finally {
        processingColorRoles = false;
      }
    }, 15_000);

    let monitoring = false;
    setInterval(async () => {
      if (monitoring) return;
      monitoring = true;
      try {
        await checkOperatorHealth(client, { discord: client.isReady(), redis: extendedClient.music.queues.redis.status === 'ready', audio: extendedClient.music.ws.active });
      } catch { console.error('Operator health monitoring could not finish.'); }
      finally { monitoring = false; }
    }, 30000);

    let running = false;
    let nextGiveawayRefresh = 0;
    extendedClient.intervals.reliability = setInterval(async () => {
      if (running) return;
      running = true;
      try {
        // console.log("Inside interval");
        // #region Topics
        const currentTime = Date.now();
        if (currentTime >= nextInmateRoleRefresh) {
          nextInmateRoleRefresh = currentTime + retryDelay;
          try {
            const currentRoleId = await trpcNode.setting.getByKey.mutate({ key: "roleIdInmate" });
            if (currentRoleId !== roleIdInmate) {
              roleIdInmate = currentRoleId;
              if (currentRoleId) inmateRoleIds.add(currentRoleId);
              inmateChecks.clear();
            }
            await loadRecordedJailRoles();
          } catch {
            console.error('Jail role settings could not be refreshed; existing releases will continue.');
          }
        }
        if (currentTime >= nextGiveawayRefresh) {
          nextGiveawayRefresh = currentTime + 30_000;
          try { await runWorker('schedules', () => deliverScheduledPosts(client)); } catch { console.error('Schedule processing is temporarily unavailable.'); }
          try { await runWorker('rooms', () => syncRoomOwnership(client)); } catch { console.error('Room ownership synchronization is temporarily unavailable.'); }
          try { await runWorker('recovery', () => processRecoveryActions(client)); } catch { console.error('Role recovery processing is temporarily unavailable.'); }
          try {
            await runWorker('giveaways', () => processGiveawayRequests(client));
            for (const giveaway of await trpcNode.giveaway.getActive.query()) {
              extendedClient.activeGiveaways.set(giveaway.giveawayId, Number(giveaway.endsAtTimestamp));
            }
          } catch {
            console.error('Giveaway management refresh failed; existing scheduled giveaways will continue.');
          }
        }
        //console.log(currentTime);

        const inmateRoles = guild.roles.cache.filter(role => inmateRoleIds.has(role.id));
        const inmates = new Map<string, GuildMember>();
        for (const role of inmateRoles.values()) {
          for (const [id, member] of role.members) inmates.set(id, member);
        }
        for (const inmate of inmateChecks.keys()) {
          if (!inmates.has(inmate)) inmateChecks.delete(inmate);
        }
        let releasesQueued = false;
        for (const inmate of inmates.keys()) {
          let check = inmateChecks.get(inmate);
          if (check && currentTime < check.at) continue;
          if (!check) {
            check = { at: 0 };
            inmateChecks.set(inmate, check);
          }
          try {
            const { user } = await trpcNode.user.getUserById.query({ id: inmate });
            const member = inmates.get(inmate);
            const roles = inmateRoles.filter(role => role.members.has(inmate));
            if (!member || !roles.size || inmateChecks.get(inmate) !== check) continue;
            const releaseAt = Number(user?.lastHeistAt) + Number(user?.jailDurationSeconds) * 1000;
            if (!user?.lastHeistAt || user.jailDurationSeconds === null || !Number.isFinite(releaseAt)) {
              throw new Error("Missing or invalid jail deadline");
            }
            if (Date.now() <= releaseAt) {
              check.at = Math.floor(releaseAt) + 1;
              continue;
            }
            for (const role of roles.values()) {
              const release = await trpcNode.recovery.queueJailRelease.mutate({ guildId: guild.id,
                userId: inmate, roleId: role.id, expectedReleaseAt: new Date(releaseAt) });
              releasesQueued ||= release.queued;
            }
            check.at = Date.now() + retryDelay;
          } catch (error) {
            check.at = Date.now() + retryDelay;
            console.error(`Inmate release failed (${inmate})`, error);
          }
        }
        if (releasesQueued) {
          try { await runWorker('recovery', () => processRecoveryActions(client)); }
          catch { console.error('Queued jail expiry processing is temporarily unavailable.'); }
        }
        if (currentTime >= nextTopicCheck) {
          nextTopicCheck = currentTime + 30000;
          try {
            const channel = client.channels.cache.get(String(process.env.GENERAL_CHANNEL_ID));
            if (!channel?.isTextBased()) throw Error('Topic channel unavailable');
            nextTopicCheck = await sendScheduledTopic(channel as TextChannel, currentTime);
          } catch {
            console.error('Scheduled topic could not be confirmed. Its queue and delivery state were retained.');
          }
        }
        // #endregion

        // #region Giveaway
        for (const [giveawayId, checkAt] of [...extendedClient.activeGiveaways]) {
          if (Date.now() < checkAt) continue;
          try {
            const giveaway = await trpcNode.giveaway.getById.mutate({ giveawayId });
            if (giveaway && !giveaway.ended) {
              const endsAt = Number(giveaway.endsAtTimestamp);
              if (!Number.isSafeInteger(endsAt) || endsAt <= 0) throw Error("Invalid giveaway end time");
              if (Date.now() < endsAt) {
                extendedClient.activeGiveaways.set(giveawayId, endsAt);
                continue;
              }
              await completeGiveaway(giveaway, await giveawayChannel(client, giveaway));
            }
            extendedClient.activeGiveaways.delete(giveawayId);
          } catch (error) {
            extendedClient.activeGiveaways.set(giveawayId, Date.now() + retryDelay);
            console.error(`Scheduled giveaway failed (${giveawayId})`, error);
          }
        }
        // #endregion
      } catch (error) {
        console.error("Scheduled tick failed", error);
      } finally {
        running = false;
      }
    }, 1000);
    (extendedClient as import('../structures/ExtendedClient').ExtendedClient).startupReady = true;
  }
}
