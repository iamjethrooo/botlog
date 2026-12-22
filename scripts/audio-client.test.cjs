const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const { Node } = require('lavaclient');
const { EventEmitter } = require('node:events');

function clientFixture(env = {}) {
  const exports = {};
  const source = fs.readFileSync('packages/bot/src/lib/utils/queue/QueueClient.ts', 'utf8');
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } }).outputText, { exports, process: { env }, require(id) {
    if (id === './QueueStore') return { QueueStore: class {} };
    if (id === 'ioredis') return { default: class Redis {} };
    return require(id);
  } });
  const commands = [];
  const client = new exports.QueueClient({ options: { redis: {} },
    connection: { host: '127.0.0.1', port: 1, password: 'fixture', secure: false },
    sendGatewayPayload: (id, command) => commands.push({ id, command }) });
  return { client, commands };
}
const track = { encoded: 'saved-encoded-track', info: {
  title: 'Fixture', uri: null, length: 6000, identifier: 'sample', author: 'Fixture',
  isSeekable: true, isStream: false, position: 0, sourceName: 'http', artworkUrl: null, isrc: null,
}, pluginInfo: {}, userData: {} };

test('Lavalink 4 results preserve the saved queue and Spotify track contract', async () => {
  const { client } = clientFixture();
  assert.ok(client instanceof Node);
  for (const [response, type, count] of [
    [{ loadType: 'track', data: track }, 'TRACK_LOADED', 1],
    [{ loadType: 'playlist', data: { info: { name: 'Playlist', selectedTrack: -1 }, tracks: [track] } }, 'PLAYLIST_LOADED', 1],
    [{ loadType: 'search', data: [track] }, 'SEARCH_RESULT', 1],
    [{ loadType: 'empty', data: null }, 'NO_MATCHES', 0],
    [{ loadType: 'error', data: { message: 'Unavailable' } }, 'LOAD_FAILED', 0],
  ]) {
    client.api.loadTracks = async query => { assert.equal(query, 'fixture-query'); return response; };
    const loaded = await client.loadTracks('fixture-query');
    assert.equal(loaded.loadType, type); assert.equal(loaded.tracks.length, count);
    if (count) { assert.equal(loaded.tracks[0].track, track.encoded); assert.equal(loaded.tracks[0].info.uri, ''); }
    if (type === 'PLAYLIST_LOADED') assert.equal(loaded.playlistInfo.name, 'Playlist');
  }
});

test('the existing Spotify resolver receives compatible results without installing its old Node plugin', async () => {
  assert.throws(() => clientFixture().client.spotify, /not configured/);
  const { client } = clientFixture({ SPOTIFY_CLIENT_ID: 'synthetic-id', SPOTIFY_CLIENT_SECRET: 'synthetic-secret' });
  client.api.loadTracks = async query => {
    assert.equal(query, 'ytsearch:Fixture Author'); return { loadType: 'search', data: [track] };
  };
  const manager = client.spotify;
  try {
    const { SpotifyTrack } = require('@lavaclient/spotify');
    const result = await new SpotifyTrack(manager, { name: 'Fixture', artists: [{ name: 'Author' }], album: { images: [] } }).resolveYoutubeTrack();
    assert.equal(result.track, track.encoded); assert.equal(result.info.title, track.info.title);
    assert.equal(client.spotify, manager);
  } finally { await manager.dispatcher.close(); }
});

test('voice handshakes include the DAVE channel ID in either event order and ignore other members', async () => {
  for (const reversed of [false, true]) {
    const { client, commands } = clientFixture(), writes = [];
    client.userId = '734333321231859847';
    const guild = '1223433266237935818', channel = '1223433266686595155';
    client.ws.session = { player: () => ({ update: async body => {
      writes.push(body);
      return { guildId: guild, track: null, volume: 100, paused: false, filters: {},
        state: { time: Date.now(), position: 0, connected: true, ping: 1 }, voice: body.voice };
    }, remove: async () => true }) };
    const player = client.players.create(guild);
    player.voice.connect(channel, { deafened: true });
    assert.equal(commands[0].command.d.channel_id, channel);
    await client.players.handleVoiceUpdate({ guild_id: guild, user_id: '999', channel_id: channel, session_id: 'other' });
    assert.equal(writes.length, 0);
    const state = { guild_id: guild, user_id: client.userId, channel_id: channel, session_id: 'session' };
    const server = { guild_id: guild, token: 'synthetic', endpoint: 'voice.example.invalid' };
    for (const event of reversed ? [server, state] : [state, server]) await client.players.handleVoiceUpdate(event);
    assert.equal(writes.length, 1); assert.equal(writes[0].voice.channelId, channel);
    assert.equal(writes[0].voice.sessionId, 'session'); assert.equal(player.voice.connected, true);
    player.voice.disconnect(); assert.equal(commands.at(-1).command.d.channel_id, null);
    await client.players.destroy(guild); assert.equal(client.players.has(guild), false);
  }
});

function queueFixture() {
  const exports = {}, client = new EventEmitter(), players = new Map(), events = [], played = [];
  client.leaveTimers = {};
  const current = { track: 'saved-encoded-track', title: 'Saved song' };
  let song = JSON.stringify(current), stopped = 0;
  client.on('musicSongPlay', () => events.push('play'));
  client.on('musicFinish', () => events.push('finish'));
  vm.runInNewContext(ts.transpileModule(fs.readFileSync('packages/bot/src/lib/utils/queue/Queue.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports, require(id) {
    if (id === '@sapphire/framework') return { container: { client } };
    if (id === '../../lifecycle') return { clearTimeout };
    if (id === '../music/buttonsCollector') return { deletePlayerEmbed: async () => {} };
    if (id === '../logger') return { default: { error() {} } };
    if (id === '../../../trpc') return { trpcNode: {} };
    return require(id);
  } });
  const player = new EventEmitter(); Object.assign(player, { playing: true,
    setVolume: async () => {}, play: async track => played.push(track), stop: async () => { stopped++; player.playing = false; } });
  const store = { client: { players: { resolve: id => players.get(id), create: id => { players.set(id, player); return player; } } },
    redis: { get: async key => key.endsWith('.current') ? song : null, del: async () => {},
      rpopset: async () => { song = null; return null; } } };
  const queue = new exports.Queue(store, 'fixture'); queue.getVolume = async () => 20;
  return { queue, player, client, played, events, stopped: () => stopped };
}

test('saved queues play encoded strings and finish or skip the final track cleanly', async () => {
  const f = queueFixture(); f.queue.createPlayer();
  assert.equal(await f.queue.start(), true); assert.deepEqual(f.played, ['saved-encoded-track']);
  f.player.emit('trackEnd', {}, 'replaced');
  await new Promise(setImmediate); assert.deepEqual(f.events, ['play']);
  assert.equal(await f.queue.next({ skipped: true }), false);
  assert.equal(f.stopped(), 1); assert.deepEqual(f.events, ['play', 'finish']);
});

test('a failed audio start leaves the queue without announcing a playing song', async () => {
  const f = queueFixture(); f.queue.createPlayer(); let left = false;
  f.player.play = async () => { throw Error('Audio unavailable'); };
  f.queue.leave = async () => { left = true; };
  assert.equal(await f.queue.start(), false); assert.equal(left, true); assert.deepEqual(f.events, []);
});

test('idle cleanup tolerates a player already removed by a voice disconnect', async () => {
  const f = queueFixture();
  f.client.leaveTimers.fixture = setTimeout(() => {}, 1000);
  try {
    await f.queue.leave();
    assert.equal(f.client.leaveTimers.fixture, undefined);
  } finally { clearTimeout(f.client.leaveTimers.fixture); }
});

function voiceCleanupFixture(deleteEmbed = async () => {}) {
  const exports = {}, app = '734333321231859847', guild = '1223433266237935818';
  const calls = { clear: 0, destroy: 0 }, forwarded = [];
  function player(channelId) {
    const value = { voice: { channelId, async handleVoiceUpdate(data) {
      forwarded.push({ player: value, channel: data.channel_id });
      if (data.user_id === app) value.voice.channelId = data.channel_id;
      return true;
    } } };
    return value;
  }
  let current = player('old-channel');
  const original = current;
  const queue = { clear: async () => { calls.clear++; }, destroyPlayer: async () => { calls.destroy++; current = undefined; } };
  class FakeClient {
    constructor() { this.ws = new EventEmitter(); this.application = { id: app }; this.logger = { error() {} }; }
  }
  class FakeMusic {
    constructor() {
      this.players = { resolve: () => current, handleVoiceUpdate: data => current?.voice.handleVoiceUpdate(data) ?? Promise.resolve(false) };
      this.queues = { get: () => queue };
    }
  }
  vm.runInNewContext(ts.transpileModule(fs.readFileSync('packages/bot/src/structures/ExtendedClient.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports, __dirname: '/fixture/structures', process: { env: { BOT_API_SECRET: 'synthetic-secret-with-at-least-32-characters' } }, require(id) {
    if (id === '@sapphire/framework') return { SapphireClient: FakeClient };
    if (id === '../lib/utils/queue/QueueClient') return { QueueClient: FakeMusic };
    if (id === '../lib/utils/music/buttonsCollector') return { deletePlayerEmbed: deleteEmbed };
    if (id === 'ioredis') return { default: class {} };
    if (id === 'dotenv') return { default: { config() {} } };
    if (id === 'path') return { default: require('node:path') };
    return require(id);
  } });
  const client = new exports.ExtendedClient();
  const listener = client.ws.listeners(require('discord.js').GatewayDispatchEvents.VoiceStateUpdate)[0];
  return { calls, forwarded, original, current: () => current,
    replace() { current = player('new-channel'); return current; },
    update: channel => listener({ guild_id: guild, user_id: app, channel_id: channel, session_id: 'fixture-session' }) };
}

test('delayed disconnect cleanup preserves a replacement player and its queue', async () => {
  let release;
  const barrier = new Promise(resolve => { release = resolve; });
  const f = voiceCleanupFixture(() => barrier);
  const cleanup = f.update(null);
  await new Promise(setImmediate);
  const replacement = f.replace();
  await f.update('new-channel');
  release(); await cleanup;
  assert.equal(f.current(), replacement);
  assert.equal(f.calls.clear, 0); assert.equal(f.calls.destroy, 0);
  assert.equal(replacement.voice.channelId, 'new-channel');
});

test('a current manual disconnect still clears the queue and removes its player', async () => {
  const f = voiceCleanupFixture();
  await f.update(null);
  assert.equal(f.current(), undefined);
  assert.equal(f.calls.clear, 1); assert.equal(f.calls.destroy, 1);
});

test('delayed disconnect cleanup preserves the same player after it rejoins voice', async () => {
  let release;
  const barrier = new Promise(resolve => { release = resolve; });
  const f = voiceCleanupFixture(() => barrier);
  const cleanup = f.update(null);
  await new Promise(setImmediate);
  await f.update('new-channel');
  release(); await cleanup;
  assert.equal(f.current(), f.original);
  assert.equal(f.calls.clear, 0); assert.equal(f.calls.destroy, 0);
  assert.equal(f.original.voice.channelId, 'new-channel');
});

test('disconnect embed cleanup cannot erase a replacement embed after an awaited delete', async () => {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync('packages/bot/src/lib/utils/music/buttonsCollector.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports, require(id) {
    if (id === './NowPlayingEmbed') return { NowPlayingEmbed: class {} };
    if (id === '../logger') return { default: { error() {} } };
    if (id === '../../lifecycle') return {};
    return require(id);
  } });
  let release, current = true, pointerDeletes = 0;
  const barrier = new Promise(resolve => { release = resolve; });
  const queue = { getEmbed: async () => 'old-embed',
    getTextChannel: async () => ({ messages: { fetch: async () => ({ delete: () => barrier }) } }),
    deleteEmbed: async () => { pointerDeletes++; } };
  const cleanup = exports.deletePlayerEmbed(queue, () => current);
  await new Promise(setImmediate);
  current = false; release(); await cleanup;
  assert.equal(pointerDeletes, 0);
  await exports.deletePlayerEmbed(queue);
  assert.equal(pointerDeletes, 1);
});
