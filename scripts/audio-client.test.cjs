const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const { Node } = require('lavaclient');
const { EventEmitter } = require('node:events');

function clientFixture(env = {}, connection = {}) {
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
    connection: { host: '127.0.0.1', port: 1, password: 'fixture', secure: false, ...connection },
    sendGatewayPayload: (id, command) => commands.push({ id, command }) });
  return { client, commands };
}
const track = { encoded: 'saved-encoded-track', info: {
  title: 'Fixture', uri: null, length: 6000, identifier: 'sample', author: 'Fixture',
  isSeekable: true, isStream: false, position: 0, sourceName: 'http', artworkUrl: null, isrc: null,
}, pluginInfo: {}, userData: {} };

test('audio reconnects after initial unavailability and repeated Lavalink restarts', { timeout: 45000 }, async t => {
  const { WebSocketServer } = require('ws');
  const { once } = require('node:events');
  let server;
  let session = 0;
  async function startServer(port) {
    server = new WebSocketServer({ host: '127.0.0.1', port });
    server.on('connection', (socket, request) => {
      assert.equal(request.url, '/v4/websocket');
      assert.equal(request.headers.authorization, 'fixture');
      assert.equal(request.headers['user-id'], '123456789');
      socket.send(JSON.stringify({ op: 'ready', resumed: false, sessionId: `session-${++session}` }));
    });
    await once(server, 'listening');
    return server.address().port;
  }
  async function stopServer() {
    const closed = once(server, 'close');
    for (const socket of server.clients) socket.terminate();
    server.close();
    await closed;
  }
  function nextEvent(emitter, event) {
    return new Promise(resolve => emitter.once(event, resolve));
  }
  const port = await startServer(0);
  await stopServer();
  const { client } = clientFixture({}, { port });
  client.api.session = id => ({ id, update: async () => {} });
  client.on('error', () => {}); // Connection refusals are expected during outages.
  t.after(async () => {
    client.ws.options.reconnecting = false;
    client.disconnect();
    if (server.address()) await stopServer();
  });
  assert.equal(client.ws.options.reconnecting.delay, 5000);
  assert.equal(client.ws.options.reconnecting.tries, Infinity);

  const initiallyUnavailable = nextEvent(client, 'error');
  let ready = nextEvent(client, 'ready');
  client.connect({ userId: '123456789' });
  await initiallyUnavailable;
  assert.equal(client.ws.active, false);
  await startServer(port);
  await ready;
  assert.equal(client.ws.active, true);
  assert.equal(client.ws.session.id, 'session-1');

  for (let restart = 0; restart < 2; restart++) {
    const disconnected = nextEvent(client, 'disconnected');
    const unavailable = nextEvent(client, 'error');
    ready = nextEvent(client, 'ready');
    await stopServer();
    assert.equal((await disconnected).reconnecting, true);
    await unavailable; // Allow a retry to fail before bringing the server back.
    assert.equal(client.ws.active, false);
    await startServer(port);
    await ready;
    assert.equal(client.ws.active, true);
    assert.equal(client.ws.session.id, `session-${restart + 2}`);
  }

  const disconnected = nextEvent(client, 'disconnected');
  client.disconnect();
  assert.equal((await disconnected).reconnecting, false);
});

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

function queueFixture(timers = { clearTimeout, setTimeout }) {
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
    if (id === '../../lifecycle') return timers;
    if (id === '../music/buttonsCollector') return { deletePlayerEmbed: async () => {} };
    if (id === '../logger') return { default: { error() {}, warn() {} } };
    if (id === '../../../trpc') return { trpcNode: {} };
    if (id === './Song') return { Song: class { constructor(track, added, requester) {
      Object.assign(this, track.info, { track: track.track, added, requester });
    } } };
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

test('skip-to follows displayed positions in the reversed Redis queue', async () => {
  for (const position of [1, 2, 4]) {
    const f = queueFixture();
    let entries = [4, 3, 2, 1].map(number => JSON.stringify({ title: `Track ${number}` }));
    let current;
    f.queue.store.redis.ltrim = async (_key, start, end) => {
      const last = end < 0 ? entries.length + end : end;
      entries = entries.slice(start, last + 1);
    };
    f.queue.store.redis.rpopset = async () => { current = entries.pop(); return current; };
    f.queue.refresh = async () => {};
    f.queue.start = async () => true;
    await f.queue.skipTo(position);
    assert.equal(JSON.parse(current).title, `Track ${position}`);
    assert.deepEqual(entries.map(entry => JSON.parse(entry).title),
      [4, 3, 2, 1].filter(number => number > position).map(number => `Track ${number}`));
  }
});

function autoplayFixture({ enabled = true, timers } = {}) {
  const f = queueFixture(timers);
  f.queue.createPlayer();
  let current = { track: 'seed-track', identifier: 'aaaaaaaaaaa', sourceName: 'youtube', title: 'Seed' };
  let lookups = 0, claims = 0, queued = false;
  f.queue.getCurrentTrack = async () => current;
  f.queue.refresh = async () => {};
  f.queue.store.redis.get = async key => key.endsWith('.autoplay') && enabled ? '1' : null;
  f.queue.store.redis.rpopset = async () => { current = null; return null; };
  f.queue.store.redis.autoplayclaim = async (_next, _current, _enabled, song) => {
    claims++;
    if (!enabled || current || queued) return 0;
    current = JSON.parse(song); return 1;
  };
  const result = { loadType: 'PLAYLIST_LOADED', tracks: ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc'].map(identifier => ({
    track: identifier, info: { identifier, sourceName: 'youtube', isStream: false, title: 'Related fixture' },
  })) };
  f.queue.store.client.loadTracks = async query => { lookups++; assert.match(query, /list=RD/); return result; };
  return { ...f, result, lookups: () => lookups, claims: () => claims, current: () => current,
    disable() { enabled = false; }, manual(value) { current = value; }, queued() { queued = true; } };
}

test('autoplay is opt-in and continues only after manual tracks are exhausted', async () => {
  const off = autoplayFixture({ enabled: false });
  await off.queue.next();
  assert.equal(off.lookups(), 0); assert.equal(off.claims(), 0);
  const manual = autoplayFixture();
  const manualTrack = { track: 'manual-track', identifier: 'ddddddddddd', sourceName: 'youtube', title: 'Manual fixture' };
  manual.queue.store.redis.rpopset = async () => { manual.manual(manualTrack); return JSON.stringify(manualTrack); };
  await manual.queue.next();
  assert.equal(manual.lookups(), 0); assert.deepEqual(manual.played, ['manual-track']);
  const f = autoplayFixture();
  await f.queue.start(); // Record the seed in the recent-track history.
  await f.queue.next();
  assert.equal(f.current().identifier, 'bbbbbbbbbbb');
  assert.equal(f.current().requester.name, 'Autoplay');
  await f.queue.next();
  assert.equal(f.current().identifier, 'ccccccccccc');
  assert.equal(f.lookups(), 2);
  assert.deepEqual(f.played, ['seed-track', 'bbbbbbbbbbb', 'ccccccccccc']);
});

test('autoplay never retries failed playback or replaces manually queued/playing tracks', async () => {
  const failed = autoplayFixture(); await failed.queue.next({ failed: true });
  assert.equal(failed.lookups(), 0);
  for (const change of ['disable', 'queued', 'playing', 'left']) {
    const f = autoplayFixture();
    let release;
    const barrier = new Promise(resolve => { release = resolve; });
    f.queue.store.client.loadTracks = async () => { await barrier; return f.result; };
    const next = f.queue.next();
    await new Promise(setImmediate);
    if (change === 'disable') f.disable();
    if (change === 'queued') f.queued();
    if (change === 'playing') f.manual({ identifier: 'manual' });
    if (change === 'left') f.queue.store.client.players.resolve = () => undefined;
    release(); await next;
    assert.equal(f.played.length, 0, change);
    if (change === 'playing') assert.equal(f.current().identifier, 'manual');
  }
});

test('autoplay exits cleanly when the provider fails or returns no new candidates', async () => {
  for (const scenario of ['error', 'empty', 'duplicate']) {
    const f = autoplayFixture();
    f.queue.store.client.loadTracks = async () => {
      if (scenario === 'error') throw Error('Synthetic provider failure');
      return { loadType: 'PLAYLIST_LOADED', tracks: scenario === 'empty' ? [] : [f.result.tracks[0]] };
    };
    await f.queue.next();
    assert.equal(f.claims(), 0); assert.equal(f.played.length, 0);
    assert.deepEqual(f.events, ['finish']);
  }
});

test('an autoplay lookup timeout does not claim or play a late result', async () => {
  const f = autoplayFixture({ timers: { setTimeout: callback => { queueMicrotask(callback); return 0; }, clearTimeout() {} } });
  let release;
  f.queue.store.client.loadTracks = () => new Promise(resolve => { release = resolve; });
  await f.queue.next();
  assert.deepEqual(f.events, ['finish']);
  release(f.result); await new Promise(setImmediate);
  assert.equal(f.claims(), 0); assert.equal(f.played.length, 0);
});

test('a failed audio start leaves the queue without announcing a playing song', async () => {
  const f = queueFixture(); f.queue.createPlayer(); let left = false;
  f.player.play = async () => { throw Error('Audio unavailable'); };
  f.queue.leave = async () => { left = true; };
  assert.equal(await f.queue.start(), false); assert.equal(left, true); assert.deepEqual(f.events, []);
});

test('provider exceptions report once, bypass replay, and finish as a failure', async () => {
  const f = queueFixture(), messages = [], finishes = [];
  f.queue.getTextChannel = async () => ({ send: async message => messages.push(message.content) });
  f.queue.getReplay = async () => true;
  let replayDisabled = false;
  f.queue.setReplay = async value => { replayDisabled = value === false; };
  f.client.on('musicFinish', (_queue, _skipped, failed) => finishes.push(failed));
  f.queue.createPlayer();
  f.player.emit('trackException', {}, { message: 'private signed URL must never be sent' });
  f.player.emit('trackEnd', {}, 'loadFailed');
  await new Promise(setImmediate);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /audio provider could not play/);
  assert.equal(messages[0].includes('private'), false);
  assert.equal(replayDisabled, true);
  assert.deepEqual(f.played, []);
  assert.deepEqual(finishes, [true]);
});

test('a load failure without an exception still reports and advances', async () => {
  const f = queueFixture(), messages = [];
  f.queue.getTextChannel = async () => ({ send: async message => messages.push(message.content) });
  f.queue.createPlayer();
  f.player.emit('trackEnd', {}, 'loadFailed');
  await new Promise(setImmediate);
  assert.equal(messages.length, 1);
  assert.deepEqual(f.events, ['finish']);
});

test('a stuck track stops and finishes even if the error notice cannot be delivered', async () => {
  const f = queueFixture();
  f.queue.getTextChannel = async () => ({ send: async () => { throw Error('missing permissions'); } });
  f.queue.createPlayer();
  f.player.emit('trackStuck');
  await new Promise(setImmediate);
  assert.equal(f.stopped(), 1);
  assert.deepEqual(f.events, ['finish']);
});

test('a normally finished queue cleans up its embed and stays in voice', async () => {
  const exports = {};
  let deleted = false;
  vm.runInNewContext(ts.transpileModule(fs.readFileSync('packages/bot/src/listeners/musicFinish.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, experimentalDecorators: true },
  }).outputText, { exports, require(id) {
    if (id === '@sapphire/framework') return { Listener: class {}, container: { client: { leaveTimers: {} } } };
    if (id === '@sapphire/decorators') return { ApplyOptions: () => value => value };
    if (id === '../lib/lifecycle') return { setTimeout: () => { throw Error('Unexpected inactivity timer'); } };
    if (id === '../lib/utils/music/buttonsCollector') return { deletePlayerEmbed: async () => { deleted = true; } };
    if (id === '../lib/utils/music/handleOptions') return { inactivityTime: () => 30000 };
    if (id === '../lib/utils/logger') return { default: { warn() {} } };
    return require(id);
  } });
  const queue = { player: { id: 'fixture' }, getTextChannel: async () => null,
    leave: async () => { throw Error('A finished queue should stay connected'); } };
  await new exports.MusicFinishListener().run(queue);
  assert.equal(deleted, true);
});

test('pause and resume stay connected without an inactivity timer; Stop still leaves', async () => {
  const exports = {}, collector = new EventEmitter();
  collector.empty = () => {};
  let paused = false, left = false, updates = 0;
  const queue = { guildID: 'fixture', get paused() { return paused; },
    getTextChannel: async () => ({}), pause: async () => { paused = true; }, resume: async () => { paused = false; },
    leave: async () => { left = true; }, tracks: async () => [], getAutoplay: async () => false,
    getCurrentTrack: async () => ({ title: 'Fixture' }),
    player: { adjustedPosition: 0, track: null, volume: 20, get paused() { return paused; } } };
  const client = { music: { queues: { get: () => queue } }, leaveTimers: {} };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync('packages/bot/src/lib/utils/music/buttonsCollector.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports, require(id) {
    if (id === '@sapphire/framework') return { container: { client } };
    if (id === './NowPlayingEmbed') return { NowPlayingEmbed: class { async NowPlayingEmbed() { return {}; } } };
    if (id === './playerControls') return { playerControls: async () => [] };
    if (id === './queueDisplay') return { showQueue: async () => {} };
    if (id === '../logger') return { default: { error() {} } };
    if (id === '../../lifecycle') return { trackCollector: value => value, isStopping: () => false,
      setTimeout: () => { throw Error('Unexpected pause inactivity timer'); }, clearTimeout() {} };
    return require(id);
  } });
  const message = { guildId: 'fixture', createMessageComponentCollector: () => collector,
    member: { voice: { channel: { members: new Map([['user', {}]]) } } } };
  await exports.default(message, {});
  const [collect] = collector.listeners('collect');
  const interaction = { customId: 'playPause', user: { id: 'user' }, deferUpdate: async () => {}, editReply: async () => { updates++; } };
  await collect(interaction);
  assert.equal(paused, true); assert.equal(left, false);
  assert.equal(Object.keys(client.leaveTimers).length, 0);
  await collect(interaction);
  assert.equal(paused, false); assert.equal(left, false); assert.equal(updates, 2);
  await collect({ ...interaction, customId: 'stop' });
  assert.equal(left, true);
});

test('a failed empty queue disconnects without scheduling an inactivity notice', async () => {
  const exports = {}, messages = [];
  let left = false;
  vm.runInNewContext(ts.transpileModule(fs.readFileSync('packages/bot/src/listeners/musicFinish.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, experimentalDecorators: true },
  }).outputText, { exports, require(id) {
    if (id === '@sapphire/framework') return { Listener: class {}, container: { client: { leaveTimers: {} } } };
    if (id === '@sapphire/decorators') return { ApplyOptions: () => value => value };
    if (id === '../lib/lifecycle') return { setTimeout: () => { throw Error('Unexpected inactivity timer'); } };
    if (id === '../lib/utils/music/buttonsCollector') return { deletePlayerEmbed: async () => {} };
    if (id === '../lib/utils/music/handleOptions') return { inactivityTime: () => 30000 };
    if (id === '../lib/utils/logger') return { default: { warn() {} } };
    return require(id);
  } });
  const queue = { getTextChannel: async () => ({ send: async message => { messages.push(message.content); throw Error('message blocked'); } }),
    leave: async () => { left = true; } };
  await new exports.MusicFinishListener().run(queue, false, true);
  assert.equal(left, true);
  assert.match(messages[0], /No playable tracks remain/);
});

test('an inaccessible old music message does not prevent disconnect cleanup', async () => {
  const f = queueFixture(); f.queue.createPlayer();
  let disconnected = false, cleared = false;
  f.queue.getEmbed = async () => { throw Error('old message unavailable'); };
  f.player.voice = { disconnect: async () => { disconnected = true; } };
  f.queue.destroyPlayer = async () => {};
  f.queue.setTextChannelID = async () => {};
  f.queue.clear = async () => { cleared = true; };
  await f.queue.leave();
  assert.equal(disconnected, true);
  assert.equal(cleared, true);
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
    if (id === '../lib/discordRest') return { createDiscordRestAgent: () => undefined };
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
    if (id === './playerControls') return {};
    if (id === './queueDisplay') return {};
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
