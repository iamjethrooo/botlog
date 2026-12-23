import * as fs from "fs";
import * as path from "path";
import { createHash } from "node:crypto";
import {
  ChannelType,
  type Client,
  type TextChannel,
  type NewsChannel,
} from "discord.js";
import { trpcNode } from "../trpc";

type Incident = {
  failedSince: number;
  announced?: boolean;
  recoveryPending?: boolean;
  sending?: "failure" | "recovery";
  nonce?: string;
  sendingViaWebhook?: boolean;
};
type State = {
  settings?: {
    guildId: string;
    alertsEnabled: boolean;
    alertChannelId: string | null;
  };
  incidents: Record<string, Incident>;
};

export async function checkOperatorHealth(
  client: Client,
  services: { discord: boolean; redis: boolean; audio: boolean },
  now = Date.now()
) {
  const alertWebhookUrl = process.env.OPERATOR_ALERT_WEBHOOK_URL;
  const alertChannelId = process.env.OPERATOR_ALERT_CHANNEL_ID;
  if (
    (alertWebhookUrl || alertChannelId) &&
    (!/^https:\/\/discord\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]+$/.test(
      alertWebhookUrl ?? ""
    ) ||
      !/^\d{17,20}$/.test(alertChannelId ?? ""))
  ) {
    throw new Error(
      "Set OPERATOR_ALERT_WEBHOOK_URL to a Discord webhook and OPERATOR_ALERT_CHANNEL_ID to its channel ID."
    );
  }
  const directory =
    process.env.BOT_DATA_DIR || path.resolve(__dirname, "../../data");
  fs.mkdirSync(directory, { recursive: true });
  const file = path.join(directory, "health-incidents.json");
  const state: State = fs.existsSync(file)
    ? JSON.parse(fs.readFileSync(file, "utf8"))
    : { incidents: {} };
  const save = () => {
    fs.writeFileSync(file + ".tmp", JSON.stringify(state));
    fs.renameSync(file + ".tmp", file);
  };
  const [settings, database, workers] = await Promise.allSettled([
    trpcNode.operations.botSettings.query({ guildId: process.env.GUILD_ID! }),
    trpcNode.operations.databaseProbe.query(),
    trpcNode.operations.workerProbe.query(),
  ]);
  if (settings.status === "fulfilled") {
    state.settings = settings.value ?? undefined;
    save();
  }
  const config = state.settings;
  const destinationChannelId = alertChannelId || config?.alertChannelId;
  if (
    !config?.alertsEnabled ||
    !destinationChannelId ||
    config.guildId !== process.env.GUILD_ID
  )
    return;
  const snapshot = {
    ...services,
    "database/API": database.status === "fulfilled",
    "background workers/delivery backlog":
      workers.status === "fulfilled" && workers.value.healthy,
  };
  let webhookVerified = false;
  for (const [service, healthy] of Object.entries(snapshot)) {
    let incident = state.incidents[service];
    if (!healthy && !incident)
      incident = state.incidents[service] = { failedSince: now };
    if (!incident) continue;
    if (healthy && !incident.announced && !incident.sending) {
      delete state.incidents[service];
      save();
      continue;
    }
    if (!incident.sending) incident.recoveryPending = healthy;
    save();
    if (
      !incident.sending &&
      !incident.recoveryPending &&
      (incident.announced || now - incident.failedSince < 90000)
    )
      continue;
    // Webhooks have no message-history reconciliation. An unconfirmed POST must
    // remain pending for operator review, even if routing changes after restart.
    if (incident.sending && (alertWebhookUrl || incident.sendingViaWebhook))
      continue;
    if (!alertWebhookUrl && !client.isReady()) continue;
    let channel: TextChannel | NewsChannel | undefined;
    if (!alertWebhookUrl) {
      const destination = await client.channels.fetch(destinationChannelId);
      if (
        !destination ||
        (destination.type !== ChannelType.GuildText &&
          destination.type !== ChannelType.GuildAnnouncement) ||
        destination.guildId !== config.guildId
      )
        continue;
      channel = destination;
    }
    if (alertWebhookUrl && !webhookVerified) {
      try {
        const response = await fetch(alertWebhookUrl, {
          signal: AbortSignal.timeout(15000),
          redirect: "error",
        });
        const webhook = await response.json();
        if (
          !response.ok ||
          !webhook ||
          typeof webhook !== "object" ||
          !("channel_id" in webhook) ||
          webhook.channel_id !== destinationChannelId
        )
          throw new Error("Unexpected webhook destination");
        webhookVerified = true;
      } catch {
        // Never expose the webhook token through a fetch error or response body.
        throw new Error(
          "Operator alert webhook destination could not be verified."
        );
      }
    }
    if (incident.sending) {
      if (!channel) continue;
      const recent = await channel.messages.fetch({ limit: 100 });
      if (
        !recent.some(
          (message) =>
            message.author.id === client.user!.id &&
            String(message.nonce) === incident.nonce
        )
      )
        continue;
    } else {
      incident.sending = incident.recoveryPending ? "recovery" : "failure";
      incident.sendingViaWebhook = Boolean(alertWebhookUrl);
      incident.nonce = createHash("sha256")
        .update(service + ":" + incident.failedSince + ":" + incident.sending)
        .digest("hex")
        .slice(0, 24);
      save();
      try {
        const content =
          (alertWebhookUrl
            ? "Botlog (server " + config.guildId + "): "
            : "Botlog: ") +
          service +
          (incident.sending === "recovery"
            ? " has recovered."
            : " has been unavailable for at least 90 seconds. Check service health and runtime logs.");
        if (alertWebhookUrl) {
          const response = await fetch(alertWebhookUrl + "?wait=true", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
            signal: AbortSignal.timeout(15000),
            redirect: "error",
          });
          const message = await response.json();
          if (
            !response.ok ||
            !message ||
            typeof message !== "object" ||
            !("id" in message) ||
            typeof message.id !== "string" ||
            !/^\d{17,20}$/.test(message.id)
          )
            throw new Error("Webhook delivery was not confirmed");
        } else if (channel) {
          await channel.send({
            content,
            nonce: incident.nonce,
            enforceNonce: true,
            allowedMentions: { parse: [] },
          });
        }
      } catch {
        if (alertWebhookUrl)
          console.error(
            "Operator alert webhook delivery is unconfirmed; review Discord and the incident journal before resolving it."
          );
        continue;
      }
    }
    if (incident.sending === "recovery") delete state.incidents[service];
    else {
      incident.announced = true;
      delete incident.sending;
      delete incident.nonce;
      delete incident.sendingViaWebhook;
    }
    save();
  }
}
