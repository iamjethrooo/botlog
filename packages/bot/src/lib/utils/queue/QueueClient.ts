import Redis from "ioredis";
import type { RedisOptions } from "ioredis";
import { Node, type NodeOptions } from "lavaclient";
import { SpotifyManager } from "@lavaclient/spotify";
import type { Track } from "@lavaclient/types/v3";
import { QueueStore } from "./QueueStore";

export interface QueueClientOptions {
  redis: Redis | RedisOptions;
}

export interface ConstructorTypes {
  options: QueueClientOptions;
  sendGatewayPayload: NodeOptions["discord"]["sendGatewayCommand"];
  connection: { host: string; port: number; password: string; secure: boolean };
}

export class QueueClient extends Node {
  public readonly queues: QueueStore;
  private spotifyManager?: SpotifyManager;

  public constructor({
    options,
    sendGatewayPayload,
    connection,
  }: ConstructorTypes) {
    super({
      info: {
        host: connection.host,
        port: connection.port,
        auth: connection.password,
        tls: connection.secure,
      },
      discord: { sendGatewayCommand: sendGatewayPayload },
      // Reconnection is opt-in in lavalink-ws-client. Keep retrying through
      // startup failures and server restarts, including extended outages.
      ws: { reconnecting: { delay: 5_000, tries: Infinity } },
    });
    this.queues = new QueueStore(
      this,
      options.redis instanceof Redis ? options.redis : new Redis(options.redis)
    );
  }

  public get spotify(): SpotifyManager {
    if (!this.spotifyManager) {
      const id = process.env.SPOTIFY_CLIENT_ID;
      const secret = process.env.SPOTIFY_CLIENT_SECRET;
      if (!id || !secret) throw new Error("Spotify search is not configured.");
      // This plugin only needs loadTracks. Keep its v3-shaped results at this
      // boundary instead of installing its incompatible Node prototype plugin.
      const manager = {
        rest: { loadTracks: (query: string) => this.loadTracks(query) },
      };
      this.spotifyManager = new SpotifyManager(
        manager as unknown as ConstructorParameters<typeof SpotifyManager>[0],
        { client: { id, secret }, autoResolveYoutubeTracks: true }
      );
    }
    return this.spotifyManager;
  }

  // Preserve saved Redis songs and the existing Spotify resolver's track shape.
  public async loadTracks(query: string): Promise<{
    loadType:
      | "TRACK_LOADED"
      | "PLAYLIST_LOADED"
      | "SEARCH_RESULT"
      | "NO_MATCHES"
      | "LOAD_FAILED";
    tracks: Track[];
    playlistInfo: { name: string; selectedTrack: number };
  }> {
    const result = await this.api.loadTracks(query);
    const playlistInfo =
      result.loadType === "playlist"
        ? result.data.info
        : { name: "", selectedTrack: -1 };
    const tracks =
      result.loadType === "track"
        ? [result.data]
        : result.loadType === "playlist"
        ? result.data.tracks
        : result.loadType === "search"
        ? result.data
        : [];
    return {
      loadType: {
        track: "TRACK_LOADED",
        playlist: "PLAYLIST_LOADED",
        search: "SEARCH_RESULT",
        empty: "NO_MATCHES",
        error: "LOAD_FAILED",
      }[result.loadType] as
        | "TRACK_LOADED"
        | "PLAYLIST_LOADED"
        | "SEARCH_RESULT"
        | "NO_MATCHES"
        | "LOAD_FAILED",
      tracks: tracks.map((track) => ({
        track: track.encoded,
        info: { ...track.info, uri: track.info.uri ?? "" },
      })),
      playlistInfo,
    };
  }
}
