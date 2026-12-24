// Inspired from skyra's queue(when it had a music feature)
import { clearTimeout, setTimeout } from '../../lifecycle';
import type {
  CommandInteraction,
  Guild,
  GuildMember,
  TextChannel,
  VoiceChannel
} from 'discord.js';
import { Song } from './Song';
import type { Track } from '@lavaclient/types/v3';
import type { DiscordResource, Player, Snowflake } from 'lavaclient';
import { container } from '@sapphire/framework';
import type { QueueStore } from './QueueStore';
import { Time } from '@sapphire/time-utilities';
import { isNullish } from '@sapphire/utilities';
import { deletePlayerEmbed } from '../music/buttonsCollector';
import Logger from '../logger';
import { trpcNode } from '../../../trpc';

export enum LoopType {
  None,
  Queue,
  Song
}

const kExpireTime = Time.Day * 2;

export interface QueueEvents {
  trackStart: (song: Song) => void;
  trackEnd: (song: Song) => void;
  finish: () => void;
}

export interface Loop {
  type: LoopType;
  current: number;
  max: number;
}

export interface AddOptions {
  requester?: Snowflake | DiscordResource;
  userInfo?: GuildMember;
  added?: number;
  next?: boolean;
}

export type Addable = string | Track | Song;

interface NowPlaying {
  song: Song;
  position: number;
}

interface QueueKeys {
  readonly next: string;
  readonly position: string;
  readonly current: string;
  readonly skips: string;
  readonly systemPause: string;
  readonly replay: string;
  readonly volume: string;
  readonly text: string;
  readonly embed: string;
  readonly autoplay: string;
}

export class Queue {
  public readonly keys: QueueKeys;
  private skipped: boolean;
  private autoplayPending = false;
  private recentTracks: string[] = [];

  public constructor(
    public readonly store: QueueStore,
    public readonly guildID: string
  ) {
    this.keys = {
      current: `music.${this.guildID}.current`,
      next: `music.${this.guildID}.next`,
      position: `music.${this.guildID}.position`,
      skips: `music.${this.guildID}.skips`,
      systemPause: `music.${this.guildID}.systemPause`,
      replay: `music.${this.guildID}.replay`,
      volume: `music.${this.guildID}.volume`,
      text: `music.${this.guildID}.text`,
      embed: `music.${this.guildID}.embed`,
      autoplay: `music.${this.guildID}.autoplay`
    };

    this.skipped = false;
  }

  public get client() {
    return container.client;
  }

  public get player(): Player {
    return this.store.client.players.resolve(this.guildID)!;
  }

  public get playing(): boolean {
    return this.player.playing;
  }

  public get paused(): boolean {
    return this.player.paused;
  }

  public get guild(): Guild {
    return this.client.guilds.cache.get(this.guildID) as Guild;
  }

  public get voiceChannel(): VoiceChannel | null {
    const id = this.voiceChannelID;
    return id
      ? (this.guild.channels.cache.get(id) as VoiceChannel) ?? null
      : null;
  }

  public get voiceChannelID(): string | null {
    if (!this.player) return null;
    return this.player.voice.channelId ?? null;
  }

  public createPlayer(): Player {
    let player = this.player;
    if (!player) {
      player = this.store.client.players.create(this.guildID);
      let failureReported = false;
      const reportFailure = async () => {
        if (failureReported) return;
        failureReported = true;
        // Provider exceptions can contain signed URLs or credentials.
        Logger.warn('Audio provider failed to play a track.');
        try {
          const channel = await this.getTextChannel();
          await channel?.send({ content: ':x: The audio provider could not play this track. Skipping it.', allowedMentions: { parse: [] } });
        } catch {
          Logger.warn('Could not deliver the playback failure notice.');
        }
      };
      player.on('trackStart', () => { failureReported = false; });
      player.on('trackException', () => { void reportFailure(); });
      player.on('trackEnd', async (_track, reason) => {
        try {
          if (this.player !== player) return;
          if (reason === 'loadFailed') await reportFailure();
          if (this.player !== player) return;
          if (!this.skipped && (reason === 'finished' || reason === 'loadFailed')) {
            await this.next({ failed: reason === 'loadFailed' });
          }
        } catch {
          Logger.error('Could not advance the music queue.');
        } finally {
          this.skipped = false;
        }
      });
      player.on('trackStuck', async () => {
        try {
          if (this.player !== player) return;
          await reportFailure();
          if (this.player !== player) return;
          await player.stop();
          await this.next({ failed: true });
        } catch {
          Logger.error('Could not recover a stuck music track.');
        }
      });
    }
    return player;
  }

  public async destroyPlayer(): Promise<void> {
    if (this.player) {
      await this.store.client.players.destroy(this.guildID);
    }
  }

  // Start the queue
  public async start(replaying = false): Promise<boolean> {
    const np = await this.nowPlaying();
    if (!np) return this.next();

    try {
      await this.player.setVolume(await this.getVolume());
      await this.player.play(np.song.track);
      if (np.song.identifier) {
        this.recentTracks.push(np.song.identifier);
        this.recentTracks = this.recentTracks.slice(-20);
      }
    } catch {
      Logger.error('Could not start audio playback.');
      try {
        const channel = await this.getTextChannel();
        await channel?.send({ content: ':x: Playback could not start. Disconnecting; try again after the audio server reconnects.', allowedMentions: { parse: [] } });
      } catch {
        Logger.warn('Could not deliver the playback failure notice.');
      }
      await this.leave();
      return false;
    }

    this.client.emit(
      replaying ? 'musicSongReplay' : 'musicSongPlay',
      this,
      np.song as Song
    );
    return true;
  }

  // Returns whether or not there are songs that can be played
  public async canStart(): Promise<boolean> {
    return (
      (await this.store.redis.exists(this.keys.current, this.keys.next)) > 0
    );
  }

  // add tracks to queue
  public async add(
    songs: Song | Array<Song>,
    options: AddOptions = {}
  ): Promise<number> {
    songs = Array.isArray(songs) ? songs : [songs];
    if (!songs.length) return 0;

    await this.store.redis.lpush(
      this.keys.next,
      ...songs.map(song => this.stringifySong(song))
    );
    await this.refresh();
    return songs.length;
  }

  public async pause(interaction?: CommandInteraction) {
    await this.player.pause(true);
    await this.setSystemPaused(false);
    if (interaction) {
      this.client.emit('musicSongPause', interaction);
    }
  }

  public async resume(interaction?: CommandInteraction) {
    await this.player.pause(false);
    await this.setSystemPaused(false);
    if (interaction) {
      this.client.emit('musicSongResume', interaction);
    }
  }

  public async getSystemPaused(): Promise<boolean> {
    return await this.store.redis
      .get(this.keys.systemPause)
      .then(d => d === '1');
  }

  public async setSystemPaused(value: boolean): Promise<boolean> {
    await this.store.redis.set(this.keys.systemPause, value ? '1' : '0');
    await this.refresh();
    return value;
  }

  /**
   * Retrieves whether or not the system should repeat the current track.
   */
  public async getReplay(): Promise<boolean> {
    return await this.store.redis.get(this.keys.replay).then(d => d === '1');
  }

  public async setReplay(value: boolean): Promise<boolean> {
    await this.store.redis.set(this.keys.replay, value ? '1' : '0');
    await this.refresh();
    this.client.emit('musicReplayUpdate', this, value);
    return value;
  }

  /**
   * Retrieves the volume of the track in the queue.
   */

  public async getVolume(): Promise<number> {
    let data = await this.store.redis.get(this.keys.volume);

    if (!data) {
      const guildQuery = await trpcNode.guild.getGuild.query({
        id: this.guildID
      });

      if (!guildQuery || !guildQuery.guild)
        await this.setVolume(this.player.volume ?? 100); // saves to both

      if (guildQuery.guild)
        data =
          guildQuery.guild.volume.toString() || this.player.volume.toString();
    }

    return data ? Number(data) : 100;
  }

  // set the volume of the track in the queue
  public async setVolume(
    value: number
  ): Promise<{ previous: number; next: number }> {
    await this.player.setVolume(value);
    const previous = await this.store.redis.getset(this.keys.volume, value);
    await this.refresh();

    await trpcNode.guild.updateVolume.mutate({
      guildId: this.guildID,
      volume: this.player.volume
    });

    this.client.emit('musicSongVolumeUpdate', this, value);
    return {
      previous: previous === null ? 100 : Number(previous),
      next: value
    };
  }

  public async seek(position: number): Promise<void> {
    await this.player.seek(position);
  }

  // connect to a voice channel
  public async connect(channelID: string): Promise<void> {
    await this.player.voice.connect(channelID, { deafened: true });
  }

  // leave the voice channel
  public async leave(): Promise<void> {
    try {
      if (await this.getEmbed()) await deletePlayerEmbed(this);
    } catch {
      // A deleted or inaccessible message must not prevent voice cleanup.
      Logger.warn('Could not remove the old music message.');
    }
    if (this.client.leaveTimers[this.guildID]) {
      clearTimeout(this.client.leaveTimers[this.guildID]);
      delete this.client.leaveTimers[this.guildID];
    }
    if (!this.player) return;
    await this.player.voice.disconnect();
    await this.destroyPlayer();
    await this.setTextChannelID(null);
    await this.clear();
  }

  public async getTextChannel(): Promise<TextChannel | null> {
    const id = await this.getTextChannelID();
    if (id === null) return null;

    const channel = this.guild.channels.cache.get(id) ?? null;
    if (channel === null) {
      await this.setTextChannelID(null);
      return null;
    }

    return channel as TextChannel;
  }

  public getTextChannelID(): Promise<string | null> {
    return this.store.redis.get(this.keys.text);
  }

  public setTextChannelID(channelID: null): Promise<null>;

  public async setTextChannelID(channelID: string): Promise<string>;
  public async setTextChannelID(
    channelID: string | null
  ): Promise<string | null> {
    if (channelID === null) {
      await this.store.redis.del(this.keys.text);
    } else {
      await this.store.redis.set(this.keys.text, channelID);
      await this.refresh();
    }

    return channelID;
  }

  public async getCurrentTrack(): Promise<Song | null> {
    const value = await this.store.redis.get(this.keys.current);
    return value ? this.parseSongString(value) : null;
  }

  public async getAt(index: number): Promise<Song | undefined> {
    const value = await this.store.redis.lindex(this.keys.next, -index - 1);
    return value ? this.parseSongString(value) : undefined;
  }

  public async removeAt(position: number): Promise<void> {
    await this.store.redis.lremat(this.keys.next, -position - 1);
    await this.refresh();
  }

  public async next({ skipped = false, failed = false } = {}): Promise<boolean> {
    if (skipped) this.skipped = true;
    // Sets the current position to 0.
    await this.store.redis.del(this.keys.position);

    // Get whether or not the queue is on replay mode.
    const replaying = await this.getReplay();

    // If not skipped (song ended) and is replaying, replay.
    if (!skipped && !failed && replaying) {
      return await this.start(true);
    }

    // If it was skipped, set replay back to false.
    if (replaying) await this.setReplay(false);

    const previous = !failed ? await this.getCurrentTrack() : null;
    const player = this.player;
    // Removes the next entry from the list and sets it as the current track.
    const entry = await this.store.redis.rpopset(
      this.keys.next,
      this.keys.current
    );
    // If there was an entry to play, refresh the state and start playing.
    if (entry) {
      await this.refresh();
      return this.start(false);
    }
    if (previous && await this.tryAutoplay(previous)) return true;
    // A user may have queued a track or left during the recommendation lookup.
    if (this.player !== player || await this.getCurrentTrack()) return false;
    if (this.player) {
      if (this.player.playing) await this.player.stop();
      this.client.emit('musicFinish', this, false, failed);
    }
    return false;
  }

  public async getAutoplay(): Promise<boolean> {
    return (await this.store.redis.get(this.keys.autoplay)) === '1';
  }

  public async setAutoplay(enabled: boolean): Promise<void> {
    if (enabled) await this.store.redis.set(this.keys.autoplay, '1');
    else await this.store.redis.del(this.keys.autoplay);
    await this.refresh();
  }

  private async tryAutoplay(previous: Song): Promise<boolean> {
    if (this.autoplayPending || previous.sourceName !== 'youtube' ||
        !/^[A-Za-z0-9_-]{11}$/.test(previous.identifier) || !await this.getAutoplay()) return false;
    const player = this.player;
    if (!player) return false;
    this.autoplayPending = true;
    let deadline: NodeJS.Timeout | undefined;
    try {
      const result = await Promise.race([
        this.store.client.loadTracks(`https://www.youtube.com/watch?v=${previous.identifier}&list=RD${previous.identifier}`),
        new Promise<never>((_resolve, reject) => {
          deadline = setTimeout(() => reject(new Error('Autoplay lookup timed out.')), 10000);
        }),
      ]);
      if (this.player !== player || result.loadType !== 'PLAYLIST_LOADED') return false;
      const candidate = result.tracks.find(track => track.info.sourceName === 'youtube' &&
        !track.info.isStream && track.info.identifier !== previous.identifier &&
        !this.recentTracks.includes(track.info.identifier));
      if (!candidate) return false;
      const song = new Song(candidate, Date.now(), { name: 'Autoplay' });
      const claimed = await this.store.redis.autoplayclaim(
        this.keys.next, this.keys.current, this.keys.autoplay, this.stringifySong(song)
      );
      if (!claimed || this.player !== player) return false;
      await this.refresh();
      return this.start();
    } catch {
      Logger.warn('Autoplay could not continue the queue.');
      return false;
    } finally {
      clearTimeout(deadline);
      this.autoplayPending = false;
    }
  }

  public count(): Promise<number> {
    return this.store.redis.llen(this.keys.next);
  }

  public async moveTracks(from: number, to: number): Promise<void> {
    await this.store.redis.lmove(this.keys.next, -from - 1, -to - 1); // work from the end of the list, since it's reversed
    await this.refresh();
  }

  public async shuffleTracks(): Promise<void> {
    await this.store.redis.lshuffle(this.keys.next, Date.now());
    await this.refresh();
  }

  public async stop(): Promise<void> {
    await this.player.stop();
  }

  public async clearTracks(): Promise<void> {
    await this.store.redis.del(this.keys.next);
  }

  public async skipTo(position: number): Promise<void> {
    // Upcoming tracks are stored in reverse order; retain the requested track
    // and everything after it, then pop it into the current-track slot.
    await this.store.redis.ltrim(this.keys.next, 0, -position);
    await this.next({ skipped: true });
  }

  public refresh() {
    return this.store.redis
      .pipeline()
      .pexpire(this.keys.next, kExpireTime)
      .pexpire(this.keys.position, kExpireTime)
      .pexpire(this.keys.current, kExpireTime)
      .pexpire(this.keys.skips, kExpireTime)
      .pexpire(this.keys.systemPause, kExpireTime)
      .pexpire(this.keys.replay, kExpireTime)
      .pexpire(this.keys.volume, kExpireTime)
      .pexpire(this.keys.text, kExpireTime)
      .pexpire(this.keys.embed, kExpireTime)
      .pexpire(this.keys.autoplay, kExpireTime)
      .exec();
  }

  public clear(): Promise<number> {
    this.recentTracks = [];
    return this.store.redis.del(
      this.keys.next,
      this.keys.position,
      this.keys.current,
      this.keys.skips,
      this.keys.systemPause,
      this.keys.replay,
      this.keys.volume,
      this.keys.text,
      this.keys.embed,
      this.keys.autoplay
    );
  }

  public async nowPlaying(): Promise<NowPlaying | null> {
    const [entry, position] = await Promise.all([
      this.getCurrentTrack(),
      this.store.redis.get(this.keys.position)
    ]);
    if (entry === null) return null;

    return {
      song: entry,
      position: isNullish(position) ? 0 : parseInt(position, 10)
    };
  }

  public async tracks(start = 0, end = -1): Promise<Song[]> {
    if (end === Infinity) end = -1;

    const tracks = await this.store.redis.lrange(this.keys.next, start, end);
    return [...tracks].map(this.parseSongString).reverse();
  }

  public async setEmbed(id: string): Promise<void> {
    await this.store.redis.set(this.keys.embed, id);
  }

  public async getEmbed(): Promise<string | null> {
    return this.store.redis.get(this.keys.embed);
  }

  public async deleteEmbed(): Promise<void> {
    await this.store.redis.del(this.keys.embed);
  }

  public stringifySong(song: Song): string {
    return JSON.stringify(song);
  }

  public parseSongString(song: string): Song {
    return JSON.parse(song);
  }
}
