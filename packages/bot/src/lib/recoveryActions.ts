import { trpcNode } from "../trpc";
import type { Client } from "discord.js";

export async function processRecoveryActions(client: Client) {
  await trpcNode.recovery.expireAttempts.mutate();
  for (const action of await trpcNode.recovery.pending.query()) {
    let restoreOnFailure: (() => Promise<unknown>) | undefined;
    let assignedJail = false;
    try {
      if (action.guildId !== process.env.GUILD_ID || !action.roleId)
        throw Error("Recovery target is unavailable.");
      const assignJail = action.kind === 'JAIL_ROLE' && await trpcNode.recovery.jailEligible.query({ id: action.id });
      const guild = await client.guilds.fetch(action.guildId);
      const member = await guild.members.fetch(action.userDiscordId);
      const role = await guild.roles.fetch(action.roleId);
      if (!role?.editable) throw Error("Role is missing or above the bot.");
      if (action.kind === 'BAIL_ROLE' && await trpcNode.recovery.jailRoleRequired.query({ id: action.id })) {
        await member.roles.add(role);
        await trpcNode.recovery.progress.mutate({ id: action.id, status: 'DONE', note: 'Release superseded by a newer jail sentence.' });
        continue;
      }
      await trpcNode.recovery.progress.mutate({
        id: action.id,
        status: "SENDING",
        note: null,
      });
      // Discord uses idempotent PUT/DELETE operations for a single member role.
      if (action.kind === 'JAIL_ROLE') {
        // A timed-out assignment may already have reached Discord. Resolve stale
        // deliveries against the current sentence instead of abandoning the role.
        if (assignJail || await trpcNode.recovery.jailRoleRequired.query({ id: action.id })) {
          await member.roles.add(role);
          assignedJail = true;
        } else {
          restoreOnFailure = () => member.roles.add(role);
          await member.roles.remove(role);
          if (await trpcNode.recovery.jailRoleRequired.query({ id: action.id })) await member.roles.add(role);
        }
      }
      else if (action.kind === "ROLE_DELIVERY") await member.roles.add(role);
      else {
        restoreOnFailure = () => member.roles.add(role);
        await member.roles.remove(role);
      }
      if (assignedJail && !(await trpcNode.recovery.jailEligible.query({ id: action.id })) &&
          !(await trpcNode.recovery.jailRoleRequired.query({ id: action.id }))) {
        restoreOnFailure = () => member.roles.add(role);
        await member.roles.remove(role);
        if (await trpcNode.recovery.jailRoleRequired.query({ id: action.id })) await member.roles.add(role);
      }
      // A new sentence can commit while Discord processes an old release.
      if (action.kind === 'BAIL_ROLE' && await trpcNode.recovery.jailRoleRequired.query({ id: action.id })) await member.roles.add(role);
      await trpcNode.recovery.progress.mutate({
        id: action.id,
        status: "DONE",
        note: null,
      });
    } catch {
      if (restoreOnFailure) await restoreOnFailure().catch(() => {});
      try {
        await trpcNode.recovery.progress.mutate({
          id: action.id,
          status: "FAILED",
          note: "Botlog could not confirm the role change. Check that the member and role still exist, then check Manage Roles permission and Botlog role position before retrying.",
        });
      } catch {
        /* Retain the last saved phase. */
      }
    }
  }
}
