const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const discord = require('discord.js');
const { EventEmitter } = require('node:events');

function load(file, dependencies = {}) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports, URL, process: { env: {} }, require(id) {
    if (Object.hasOwn(dependencies, id)) return dependencies[id];
    throw Error('Unexpected dependency: ' + id);
  } });
  return exports;
}
const youtube = load('packages/bot/src/lib/utils/music/youtubeQuery.ts');
test('YouTube playlist links normalize consistently without changing unrelated URLs', () => {
  for (const url of [
    'https://www.youtube.com/playlist?list=PL_fixture&si=ignored',
    'https://www.youtube.com/watch?v=aaaaaaaaaaa&list=PL_fixture&index=4',
    'https://youtu.be/aaaaaaaaaaa?list=PL_fixture',
    'https://music.youtube.com/watch?v=aaaaaaaaaaa&list=PL_fixture',
    'https://music.youtube.com/playlist?list=PL_fixture&si=ignored',
  ]) {
    assert.equal(youtube.youtubeQuery(url).query, 'https://www.youtube.com/playlist?list=PL_fixture');
    assert.equal(youtube.youtubeQuery(url).playlist, true);
  }
  for (const url of ['https://youtube.com.attacker.invalid/watch?list=PL_fixture',
    'https://example.invalid/audio', 'https://www.youtube.com/watch?v=aaaaaaaaaaa', 'Fixture search']) {
    assert.equal(youtube.youtubeQuery(url).query, url);
    assert.equal(youtube.youtubeQuery(url).playlist, false);
  }
});

test('YouTube Music song share links load as individual tracks without share parameters', () => {
  for (const url of ['https://music.youtube.com/watch?v=aaaaaaaaaaa',
    'https://music.youtube.com/watch?v=aaaaaaaaaaa&si=share-token&feature=share',
    '  https://music.youtube.com/watch?v=aaaaaaaaaaa&si=share-token  ']) {
    const normalized = youtube.youtubeQuery(url);
    assert.equal(normalized.query, 'https://www.youtube.com/watch?v=aaaaaaaaaaa');
    assert.equal(normalized.playlist, false);
  }
  const album = youtube.youtubeQuery('https://music.youtube.com/playlist?list=OLAK5uy_fixture&si=share');
  assert.equal(album.query, 'https://www.youtube.com/playlist?list=OLAK5uy_fixture');
  assert.equal(album.playlist, true);
  for (const url of ['https://music.youtube.com.attacker.invalid/watch?v=aaaaaaaaaaa',
    'https://music.youtube.com/watch?v=invalid', 'https://music.youtube.com/browse/fixture']) {
    assert.equal(youtube.youtubeQuery(url).query, url);
  }
});

test('YouTube Music song links reach the track loader as canonical URLs and retain the requester', async () => {
  let loaded;
  const { default: search } = load('packages/bot/src/lib/utils/music/searchSong.ts', {
    '@sapphire/framework': { container: { client: { music: { loadTracks: async query => {
      loaded = query;
      return { loadType: 'TRACK_LOADED', tracks: [{ track: 'fixture', info: { title: 'Fixture song', uri: 'https://example.invalid/fixture' } }] };
    } } } } }, 'discord.js': discord, '@lavaclient/spotify': { SpotifyItemType: {} }, './youtubeQuery': youtube,
    '../queue/Song': { Song: class { constructor(track, _added, requester) { Object.assign(this, track.info, { track: track.track, requester }); } } },
  });
  const [message, tracks] = await search('https://music.youtube.com/watch?v=aaaaaaaaaaa&si=share', { id: 'listener', username: 'Listener' });
  assert.equal(loaded, 'https://www.youtube.com/watch?v=aaaaaaaaaaa');
  assert.equal(tracks.length, 1); assert.equal(tracks[0].requester.id, 'listener');
  assert.match(message, /Fixture song/);
});

test('playlist resolution preserves all available tracks, order, requester, and import count', async () => {
  const requests = [];
  const client = { music: { loadTracks: async query => {
    requests.push(query);
    return { loadType: 'PLAYLIST_LOADED', playlistInfo: { name: 'Fixture Playlist' },
      tracks: [1, 2, 3].map(number => ({ track: String(number), info: { title: `Fixture ${number}` } })) };
  } } };
  const { default: search } = load('packages/bot/src/lib/utils/music/searchSong.ts', {
    '@sapphire/framework': { container: { client } }, 'discord.js': discord,
    '@lavaclient/spotify': { SpotifyItemType: {} }, './youtubeQuery': youtube,
    '../queue/Song': { Song: class { constructor(track, _added, requester) { Object.assign(this, track.info, { track: track.track, requester }); } } },
  });
  for (const url of ['https://www.youtube.com/watch?v=aaaaaaaaaaa&list=PL_fixture',
    'https://music.youtube.com/playlist?list=PL_fixture&si=share',
    'https://music.youtube.com/watch?v=aaaaaaaaaaa&list=PL_fixture&si=share']) {
    const [message, tracks] = await search(url, { id: 'user', username: 'Listener' });
    assert.equal(requests.at(-1), 'https://www.youtube.com/playlist?list=PL_fixture');
    assert.deepEqual(Array.from(tracks, track => track.track), ['1', '2', '3']);
    assert.equal(tracks[0].requester.id, 'user'); assert.match(message, /3 available tracks/);
  }
  for (const loadType of ['PLAYLIST_LOADED', 'NO_MATCHES', 'LOAD_FAILED', 'SEARCH_RESULT']) {
    client.music.loadTracks = async () => ({ loadType, tracks: [], playlistInfo: { name: 'Empty' } });
    const [reason, empty] = await search('https://www.youtube.com/playlist?list=PL_fixture', {});
    assert.equal(empty.length, 0); assert.ok(reason.length > 0);
  }
});

test('player controls have explicit styles, clear labels, and a visible autoplay state', async () => {
  const { playerControls } = load('packages/bot/src/lib/utils/music/playerControls.ts', {
    'discord.js': discord, '../logger': { default: { warn() {} } },
    './NowPlayingEmbed': { NowPlayingEmbed: class {} },
  });
  for (const autoplay of [false, true]) {
    const rows = await playerControls({ paused: autoplay, getAutoplay: async () => autoplay });
    const buttons = rows.flatMap(row => row.toJSON().components);
    assert.equal(buttons.find(button => button.custom_id === 'playPause').label, autoplay ? 'Resume' : 'Pause');
    assert.equal(buttons.find(button => button.custom_id === 'autoplay').label, autoplay ? 'Autoplay: On' : 'Autoplay: Off');
    assert.ok(buttons.every(button => Number.isInteger(button.style)));
    assert.ok(buttons.some(button => button.label === 'Stop & Leave'));
    assert.ok(buttons.some(button => button.label === 'View Queue'));
  }
});

test('changing autoplay refreshes both the player card and its button state', async () => {
  const nowPlaying = load('packages/bot/src/lib/utils/music/NowPlayingEmbed.ts', {
    'discord.js': discord, 'string-progressbar': { default: require('string-progressbar') },
  });
  const { refreshPlayerControls } = load('packages/bot/src/lib/utils/music/playerControls.ts', {
    'discord.js': discord, '../logger': { default: { warn() {} } }, './NowPlayingEmbed': nowPlaying,
  });
  for (const enabled of [false, true]) {
    const edits = [];
    const current = { title: 'Fixture '.repeat(80), uri: 'https://example.invalid/fixture',
      thumbnail: 'https://example.invalid/image.png', sourceName: 'youtube', length: 10000, isSeekable: true };
    await refreshPlayerControls({ paused: false, player: { adjustedPosition: 1000, volume: 80 },
      getCurrentTrack: async () => current, getAutoplay: async () => enabled, tracks: async () => [], getEmbed: async () => 'card',
      getTextChannel: async () => ({ messages: { fetch: async () => ({ edit: async payload => edits.push(payload) }) } }) });
    assert.equal(edits.length, 1);
    const embed = edits[0].embeds[0].toJSON();
    assert.ok(embed.title.length <= 256);
    assert.equal(embed.fields.find(field => field.name === 'Autoplay').value, enabled ? 'On · related tracks' : 'Off');
    const button = edits[0].components.flatMap(row => row.toJSON().components).find(button => button.custom_id === 'autoplay');
    assert.equal(button.label, enabled ? 'Autoplay: On' : 'Autoplay: Off');
  }
});

function controlsFixture() {
  const collector = new EventEmitter(), events = [], replies = [];
  let autoplay = false;
  const queue = { player: { track: null, volume: 100 }, getTextChannel: async () => ({}),
    getCurrentTrack: async () => null, getAutoplay: async () => autoplay,
    setAutoplay: async value => { events.push('autoplay'); autoplay = value; },
    leave: async () => events.push('leave'), next: async () => events.push('next') };
  const { default: controls } = load('packages/bot/src/lib/utils/music/buttonsCollector.ts', {
    '@sapphire/framework': { container: { client: { music: { queues: { get: () => queue } } } } },
    'discord.js': discord, './NowPlayingEmbed': { NowPlayingEmbed: class {} },
    '../logger': { default: { warn() {}, error() {} } },
    '../../lifecycle': { trackCollector: value => value, isStopping: () => false },
    './playerControls': { playerControls: async () => [] },
    './queueDisplay': { showQueue: async () => events.push('showQueue') },
  });
  const message = { guildId: 'guild', member: { voice: { channel: { members: new Map([['user', {}]]) } } },
    createMessageComponentCollector: () => collector };
  return { queue, events, replies, async start() { await controls(message, {}); },
    async click(customId, user = 'user') {
      const [collect] = collector.listeners('collect');
      await collect({ customId, user: { id: user }, reply: async payload => replies.push(payload),
        deferUpdate: async () => events.push('deferUpdate'), deferReply: async () => events.push('deferReply'),
        editReply: async () => events.push('editReply'), followUp: async payload => replies.push(payload) });
    } };
}

test('Stop, Skip, Autoplay, and Queue buttons acknowledge before their actions', async () => {
  for (const [button, action, acknowledgment] of [
    ['stop', 'leave', 'deferUpdate'], ['next', 'next', 'deferUpdate'],
    ['autoplay', 'autoplay', 'deferUpdate'], ['queue', 'showQueue', 'deferReply'],
  ]) {
    const f = controlsFixture(); await f.start(); await f.click(button);
    assert.equal(f.events[0], acknowledgment); assert.equal(f.events[1], action);
  }
});

test('music controls reject people outside the voice channel and obsolete players', async () => {
  const f = controlsFixture(); await f.start(); await f.click('stop', 'outsider');
  assert.equal(f.events.length, 0); assert.equal(f.replies[0].ephemeral, true);
  f.queue.player = {};
  await f.click('stop');
  assert.equal(f.events.length, 0); assert.match(f.replies[1].content, /expired/);
});

test('a failed player operation produces a safe response instead of an unhandled rejection', async () => {
  const f = controlsFixture(); await f.start();
  f.queue.next = async () => { throw Error('Private provider details'); };
  await f.click('next');
  assert.match(f.replies[0].content, /could not complete/);
  assert.doesNotMatch(f.replies[0].content, /Private provider details/);
});
