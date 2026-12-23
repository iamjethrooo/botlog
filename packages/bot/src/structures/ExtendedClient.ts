import { SapphireClient } from "@sapphire/framework";
import {
  GatewayDispatchEvents,
  GatewayIntentBits,
  Partials,
  Message,
} from "discord.js";
import { QueueClient } from "../lib/utils/queue/QueueClient";
import Redis from "ioredis";
import { deletePlayerEmbed } from "../lib/utils/music/buttonsCollector";
import path from "path";
import dotenv from "dotenv";
import { createDiscordRestAgent } from '../lib/discordRest';

dotenv.config({
  path: path.resolve(__dirname, "../../../../.env"),
});
if (!process.env.BOT_API_SECRET || process.env.BOT_API_SECRET.length < 32) {
  throw new Error('BOT_API_SECRET must contain at least 32 characters before the bot starts.');
}

export class ExtendedClient extends SapphireClient {
  startupReady = false;
  readonly music: QueueClient;
  leaveTimers: { [key: string]: NodeJS.Timeout };
  snipes: Map<string, Message[]>;
  editsnipes: Map<string, Message>;
  intervals: { [key: string]: NodeJS.Timeout };
  timestamps: { [key: string]: string };
  heistMembers: String[];
  heistLeader: String;
  heistIsOngoing: boolean;
  rrPlayers: [];
  rrBet: Number;
  rrIsOngoing: boolean;
  rrActive = false;
  activeGiveaways = new Map<string, number>();
  holdupMembers: String[];
  holdupLeader: String;
  holdupIsOngoing: boolean;
  holdupVictim: String;

  public constructor() {
    super({
      rest: { agent: createDiscordRestAgent() },
      defaultPrefix: process.env.PREFIX,
      caseInsensitivePrefixes: true,
      caseInsensitiveCommands: true,
      loadMessageCommandListeners: true,
      intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.GuildMessageReactions,
        GatewayIntentBits.GuildVoiceStates,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.GuildPresences,
      ],
      partials: [Partials.Message, Partials.Reaction],
      logger: { level: 100 },
    });

    this.music = new QueueClient({
      sendGatewayPayload: (id, payload) =>
        this.guilds.cache.get(id)?.shard?.send(payload),
      options: {
        redis: new Redis({
          host: process.env.REDIS_HOST || "",
          port: Number.parseInt(process.env.REDIS_PORT!) || 6379,
          password: process.env.REDIS_PASSWORD || "",
          db: Number.parseInt(process.env.REDIS_DB!) || 0,
          connectTimeout: 5000,
          maxRetriesPerRequest: 1,
          enableOfflineQueue: false,
          autoResendUnfulfilledCommands: false,
          retryStrategy: times => Math.min(times * 500, 5000),
        }),
      },
      connection: {
        host: process.env.LAVA_HOST || "",
        password: process.env.LAVA_PASS || "",
        port: process.env.LAVA_PORT ? +process.env.LAVA_PORT : 1339,
        secure: process.env.LAVA_SECURE === "true" ? true : false,
      },
    });

    this.ws.on(GatewayDispatchEvents.VoiceServerUpdate, (data) => {
      void this.music.players.handleVoiceUpdate(data).catch(() => this.logger.error("Audio voice update failed."));
    });

    this.ws.on(GatewayDispatchEvents.VoiceStateUpdate, async (data) => {
      // Keep the event tied to its observed player. Cleanup can await Redis or
      // Discord while a newer connection creates or rejoins a player.
      const player = this.music.players.resolve(data.guild_id);
      if (!player) return;
      try {
        await player.voice.handleVoiceUpdate(data);
        if (!data.channel_id && data.user_id === this.application?.id) {
          const stillDisconnected = () =>
            this.music.players.resolve(data.guild_id) === player && !player.voice.channelId;
          if (!stillDisconnected()) return;
          const queue = this.music.queues.get(data.guild_id);
          await deletePlayerEmbed(queue, stillDisconnected);
          if (!stillDisconnected()) return;
          await queue.clear();
          if (stillDisconnected()) await queue.destroyPlayer();
        }
      } catch {
        this.logger.error("Audio voice update failed.");
      }
    });

    this.leaveTimers = {};

    this.snipes = new Map<string, Message[]>();
    this.editsnipes = new Map<string, Message>();

    this.intervals = {};
    this.heistMembers = [];
    this.heistLeader = "";
    this.timestamps = {};
    this.heistIsOngoing = false;
    this.rrPlayers = [];
    this.rrBet = 0;
    this.rrIsOngoing = false;
    this.holdupMembers = [];
    this.holdupLeader = "";
    this.holdupVictim = "";
    this.holdupIsOngoing = false;
  }
}

declare module "@sapphire/framework" {
  interface SapphireClient {
    readonly music: QueueClient;
    leaveTimers: { [key: string]: NodeJS.Timeout };
    snipes: Map<string, Message[]>;
    editsnipes: Map<string, Message>;
    heistMembers: String[];
    heistLeader: String;
    intervals: { [key: string]: NodeJS.Timeout };
    timestamps: { [key: string]: string };
    heistIsOngoing: boolean;
    rrPlayers: String[];
    rrBet: Number;
    rrIsOngoing: boolean;
    rrActive: boolean;
    activeGiveaways: Map<string, number>;
    holdupMembers: String[];
    holdupLeader: String;
    holdupIsOngoing: boolean;
    holdupVictim: String;
  }
}
