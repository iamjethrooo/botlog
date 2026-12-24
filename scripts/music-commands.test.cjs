const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const discord = require('discord.js');
const { EventEmitter } = require('node:events');

function load(file, dependencies) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, experimentalDecorators: true },
  }).outputText, { exports, process: { env: {} }, URL, require(id) {
    if (Object.hasOwn(dependencies, id)) return dependencies[id];
    throw Error('Unexpected dependency: ' + id);
  } });
  return exports;
}

const track = { title: 'Fixture current track', uri: 'https://example.invalid/current', isSeekable: true, length: 10000 };
function fixture(name, options = {}, searchResult = ['Fixture queued', [track]]) {
  const responses = [], calls = [], events = [], pending = [], collectors = [];
  const call = (method, value) => { calls.push({ method, value }); };
  let current = track;
  let upcoming = [{ ...track, title: 'First upcoming' }, { ...track, title: 'Second upcoming' }];
  const player = { filters: {}, paused: false, track: { info: track },
    seek: async value => call('seek', value), setFilters: async value => call('filters', value),
    voice: { connect: async value => call('connect', value) } };
  const message = { createMessageComponentCollector: () => {
    const collector = new EventEmitter(); collectors.push(collector); return collector;
  }, edit: async () => {} };
  const interaction = { id: 'interaction', guildId: 'guild', user: { id: 'user' }, deferred: false, replied: false,
    guild: { id: 'guild', voiceStates: { cache: new Map([['user', { channel: { id: 'voice', name: 'Fixture voice' } }]]) },
      members: { fetch: async () => ({ voice: { channel: { id: 'voice' } } }) } },
    channel: { id: 'text' }, options: {
      getInteger: key => options[key], getNumber: key => options[key], getString: key => options[key], getBoolean: key => options[key],
    }, deferReply: async () => { interaction.deferred = true; },
    reply: async payload => { interaction.replied = true; responses.push(payload); return message; },
    editReply: async payload => { responses.push(payload); return message; },
    followUp: async payload => { responses.push(payload); return message; } };
  const queue = { player, getCurrentTrack: async () => current, tracks: async () => upcoming, count: async () => upcoming.length,
    getAutoplay: async () => false, setAutoplay: async value => call('autoplay', value),
    setTextChannelID: async () => {}, createPlayer: () => player,
    pause: async i => { call('pause'); player.paused = true; if (i) client.emit('musicSongPause', i); },
    resume: async i => { call('resume'); player.paused = false; if (i) client.emit('musicSongResume', i); },
    next: async value => call('next', value), skipTo: async value => call('skipTo', value),
    moveTracks: async (...value) => call('move', value), removeAt: async value => call('remove', value),
    shuffleTracks: async () => call('shuffle'), setVolume: async value => call('volume', value),
    leave: async () => call('leave'), add: async value => call('add', value), start: async () => { call('start'); return true; } };
  const client = { music: { queues: { get: () => queue }, players: { resolve: () => player, has: () => true }, ws: { active: true, session: {} } },
    emit(event, ...args) { events.push(event); if (listeners[event]) pending.push(listeners[event].run(...args)); } };
  const framework = { Command: class {}, Listener: class {}, container: { client } };
  const dependencies = {
    '@sapphire/decorators': { ApplyOptions: () => value => value }, '@sapphire/framework': framework, 'discord.js': discord,
    '../../lib/musicTest': { musicTests: new Set() },
    '../../lib/utils/music/searchSong': { default: async () => searchResult },
    '../../lib/utils/logger': { default: { error() {} } },
    '../../lib/utils/music/playerControls': { refreshPlayerControls: async () => {} },
    'genius-discord-lyrics': { GeniusLyrics: class { async fetchLyrics() { call('lyrics'); return 'Synthetic fixture text.'; } } },
    '@sapphire/discord.js-utilities': { PaginatedMessage: class {
      addPageEmbed() { return this; } async run() { call('lyricsPages'); }
    } },
  };
  const { pagedList } = load('packages/bot/src/lib/pagedList.ts', {
    'discord.js': discord, './lifecycle': { trackCollector: value => value, isStopping: () => false },
  });
  dependencies['../../lib/pagedList'] = { pagedList };
  dependencies['../../lib/utils/music/queueDisplay'] = load('packages/bot/src/lib/utils/music/queueDisplay.ts', {
    'discord.js': discord, '../../pagedList': { pagedList },
  });
  const listeners = {};
  for (const event of ['musicSongPause', 'musicSongResume', 'musicSongSkipNotify']) {
    const exports = load(`packages/bot/src/listeners/${event}.ts`, dependencies);
    listeners[event] = new (Object.values(exports)[0])();
  }
  const exports = load(`packages/bot/src/commands/music/${name}.ts`, dependencies);
  const command = new (Object.values(exports)[0])();
  return { command, interaction, queue, player, client, responses, calls, events, collectors,
    setCurrent(value) { current = value; }, setUpcoming(value) { upcoming = value; },
    async run() { await command.chatInputRun(interaction); await Promise.all(pending); } };
}

test('/queue shows the current track when there are no upcoming tracks', async () => {
  const f = fixture('queue'); f.setUpcoming([]); await f.run();
  assert.equal(f.interaction.deferred, true);
  const embed = f.responses[0].embeds[0].toJSON();
  assert.match(embed.description, /Now playing:.*Fixture current track/);
  assert.match(embed.description, /No upcoming tracks/);
});

test('/queue handles an idle player and bounds long metadata within Discord embed limits', async () => {
  const idle = fixture('queue'); idle.setCurrent(null); idle.setUpcoming([]); await idle.run();
  assert.match(idle.responses[0].embeds[0].toJSON().description, /No upcoming tracks/);
  const f = fixture('queue');
  f.setCurrent({ ...track, title: '*'.repeat(1000), uri: 'https://example.invalid/' + 'x'.repeat(400) });
  f.setUpcoming(Array.from({ length: 11 }, (_, index) => ({ ...track, title: '*'.repeat(1000), uri: 'https://example.invalid/' + 'x'.repeat(400), index })));
  await f.run();
  const payload = f.responses[0], embed = payload.embeds[0].toJSON();
  assert.ok(embed.description.length <= 4096);
  assert.match(embed.description, /10\. /);
  assert.doesNotMatch(embed.description, /11\. /);
  assert.equal(payload.components[0].toJSON().components[1].disabled, false);
  const [collect] = f.collectors[0].listeners('collect');
  const updates = [];
  await collect({ user: { id: 'user' }, customId: 'interaction:next', deferUpdate: async () => {}, editReply: async payload => updates.push(payload) });
  assert.match(updates[0].embeds[0].toJSON().description, /11\. /);
  assert.equal(updates[0].components[0].toJSON().components[1].disabled, true);
});

test('/move changes the requested positions and acknowledges success', async () => {
  const f = fixture('move', { 'current-position': 1, 'new-position': 2 }); await f.run();
  assert.equal(f.calls[0].method, 'move'); assert.deepEqual(Array.from(f.calls[0].value), [0, 1]);
  assert.match(f.responses[0], /Moved track 1 to position 2/);
});

test('/skip responds while idle without advancing an empty queue', async () => {
  const f = fixture('skip'); f.setCurrent(null); await f.run();
  assert.match(f.responses[0], /no current track/i); assert.equal(f.calls.length, 0);
});

for (const [name, options, method, value] of [
  ['pause', {}, 'pause'], ['resume', {}, 'resume'], ['seek', { seconds: 2 }, 'seek', 2000],
  ['skip', {}, 'next'], ['skipto', { position: 2 }, 'skipTo', 2], ['shuffle', {}, 'shuffle'],
  ['remove', { position: 1 }, 'remove', 0], ['volume', { setting: 80 }, 'volume', 80], ['leave', {}, 'leave'],
]) test(`/${name} invokes the expected operation and replies`, async () => {
  const f = fixture(name, options); await f.run();
  assert.equal(f.calls[0].method, method);
  if (value !== undefined) assert.equal(f.calls[0].value, value);
  assert.ok(f.responses.length > 0, 'The interaction must receive a response');
});

for (const name of ['nightcore', 'vaporwave', 'karaoke', 'bassboost']) test(`/${name} toggles filters on and off`, async () => {
  const f = fixture(name); await f.run(); await f.run();
  assert.equal(f.calls.filter(call => call.method === 'filters').length, 2);
  assert.match(f.responses[0], /enabled/); assert.match(f.responses[1], /disabled/);
});

test('/play queues synthetic search metadata without accessing a provider', async () => {
  const f = fixture('play', { query: 'fixture' }); await f.run();
  assert.equal(f.calls[0].method, 'add'); assert.match(f.responses[0].content, /Fixture queued/);
});

test('/summon creates a player and connects to the requesting voice channel', async () => {
  const f = fixture('summon'); f.queue.player = null; await f.run();
  assert.equal(f.calls[0].method, 'connect'); assert.equal(f.calls[0].value, 'voice');
  assert.match(f.responses[0], /Joining Fixture voice/);
});

test('/lyrics handles synthetic provider output without external requests', async () => {
  const f = fixture('lyrics', { title: 'Fixture' }); await f.run();
  assert.equal(f.calls[0].method, 'lyrics'); assert.equal(f.calls[1].method, 'lyricsPages');
  assert.ok(f.responses.length > 0);
});

test('/music-test refuses an occupied player without loading or playing audio', async () => {
  const f = fixture('music-test'); await f.run();
  assert.match(f.responses[0], /player or queue is in use/); assert.equal(f.calls.length, 0);
});

test('/autoplay enables the voice-session setting and acknowledges the change', async () => {
  const f = fixture('autoplay', { enabled: true }); await f.run();
  assert.equal(f.calls[0].method, 'autoplay'); assert.equal(f.calls[0].value, true);
  assert.match(f.responses[0], /Autoplay is on/);
});

test('/play does not join voice for an unavailable playlist and edits its deferred reply', async () => {
  const f = fixture('play', { query: 'fixture' }, ['Playlist is unavailable.', []]);
  f.queue.player = null;
  f.queue.createPlayer = () => { throw Error('Should not join for an empty result'); };
  await f.run();
  assert.equal(f.interaction.deferred, true); assert.equal(f.calls.length, 0);
  assert.match(f.responses[0].content, /unavailable/);
});

test('/play rechecks voice membership after loading and reports failed startup', async () => {
  const left = fixture('play', { query: 'fixture' });
  left.interaction.guild.voiceStates.cache.clear(); await left.run();
  assert.match(left.responses[0], /Join a voice channel/); assert.equal(left.calls.length, 0);
  const failed = fixture('play', { query: 'fixture' });
  failed.setCurrent(null); failed.queue.start = async () => false; await failed.run();
  assert.match(failed.responses[0], /playback could not start/);
});
