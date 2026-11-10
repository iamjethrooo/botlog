import { ApplyOptions } from "@sapphire/decorators";
import { Listener, ListenerOptions, container } from "@sapphire/framework";
import { type Client, type TextChannel } from "discord.js";
import { trpcNode } from "../trpc";
import { completeGiveaway } from "../lib/giveawayCompletion";
import * as fs from "fs";
import { topicFile } from '../lib/topicState';
import { setInterval } from '../lib/lifecycle';

@ApplyOptions<ListenerOptions>({
  once: true,
  event: "ready",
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

    const roleIdInmate = await trpcNode.setting.getByKey.mutate({
      key: "roleIdInmate",
    });
    console.log(`Fetched Inmate ID: ${roleIdInmate}`);

    let inmateRole = guild.roles.cache.find((role) => role.id == roleIdInmate!);
    console.log("Fetched Inmate Role");

    let lastExecutionTime = 1762695426597;
    //await guild.members.fetch();
    //console.log("Fetched guild members");

    extendedClient.activeGiveaways = (
      await trpcNode.giveaway.getActive.query()
    ).map((giveaway) => {
      return giveaway.giveawayId;
    });

    let running = false;
    extendedClient.intervals.reliability = setInterval(async () => {
      if (running) return;
      running = true;
      try {
        // console.log("Inside interval");
        // #region Topics
        const currentTime = Date.now();
        //console.log(currentTime);

        let inmates = guild.roles.cache
          .get(String(roleIdInmate))
          ?.members.map((member) => member.id);
        for (const inmate of inmates ?? []) {
          try {
            let user = await trpcNode.user.getUserById.query({
              id: inmate,
            });
            let lastHeistDate = Number(user.user?.lastHeistDate);
            if (
              (Date.now() - lastHeistDate) / 1000 >
              Number(user.user?.jailTime)
            ) {
              let member = guild.members.cache.get(inmate);
              await member?.roles.remove(inmateRole!);
            }
          } catch (error) {
            console.error(`Inmate release failed (${inmate})`, error);
          }
        }
        // lastExecutionTime + minutes * 60 * 1000;
        const nextExecutionTime = lastExecutionTime + 180 * 60 * 1000; // 30 minutes in milliseconds
        // console.log("Current Time: " + currentTime);
        // console.log("Next Execution Time: " + nextExecutionTime);
        try {
          if (currentTime >= nextExecutionTime) {
            // if (false) {
            lastExecutionTime = currentTime;
            // dev 1223433266686595154
            // prod 669193383503200266
            const targetChannel = client.channels.cache.get(
              String(process.env.GENERAL_CHANNEL_ID)
            );
            // fs.readFile(
            //   path.join(__dirname, "../../src/resources/other/topics.txt"),
            //   "utf8",
            //   (err, content) => {
            //     if (err) {
            //       console.error("Error reading the file: ", err);
            //     }
            //     const lines = content
            //       .split("\n")
            //       .filter((line) => line.trim() !== "");
            //     // console.log(content);
            //     const randomIndex = Math.floor(Math.random() * lines.length);
            //     const randomLine = lines[randomIndex];
            //     (<TextChannel>targetChannel).send(randomLine);
            //   }
            // );
            let topic = getRandomTopicAndRemove();

            if (!topic) {
              console.log("Nothing to send, boss.");
            } else {
              await (<TextChannel>targetChannel).send(topic);
            }
          }
        } catch (error) {
          console.error("Scheduled topic failed", error);
        }
        // #endregion

        // #region Giveaway
        // Snapshot avoids skipping the next ID when successful work removes an entry.
        for (const giveawayId of [...extendedClient.activeGiveaways]) {
          try {
            const giveaway = await trpcNode.giveaway.getById.mutate({
              giveawayId: giveawayId.toString(),
            });
            if (giveaway && (!Number.isSafeInteger(Number(giveaway.endsAt)) || Number(giveaway.endsAt) <= 0))
              throw Error(`Invalid giveaway end time (${giveawayId})`);
            if (!giveaway || giveaway.ended || Date.now() >= Number(giveaway.endsAt)) {
              if (giveaway && !giveaway.ended) {
                await completeGiveaway(giveaway, client.channels.cache.get(
                  String(process.env.GIVEAWAY_CHANNEL_ID)
                ) as TextChannel);
              }

              // Remove giveaway from active list
              const index = extendedClient.activeGiveaways.indexOf(giveawayId);
              if (index >= 0) extendedClient.activeGiveaways.splice(index, 1);
            }
          } catch (error) {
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

function getRandomTopicAndRemove() {
  const FILE = topicFile();
  const TEMP = FILE + '.tmp';
  if (!fs.existsSync(FILE)) {
    console.log("topics.txt not found");
    return null;
  }

  const data = fs.readFileSync(FILE, "utf8").trim();

  if (!data) {
    console.log("No topics left.");
    return null;
  }

  const lines = data.split("\n").filter(Boolean);

  const index = Math.floor(Math.random() * lines.length);
  const topic = lines[index];

  lines.splice(index, 1);

  fs.writeFileSync(TEMP, lines.join("\n"), "utf8");
  fs.renameSync(TEMP, FILE);

  return topic;
}
