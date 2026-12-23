const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

async function checkProviders(mode) {
  const app = '734333321231859847', guild = '1223433266237935818';
  let now = 1_000_000, active, sampleNumber = -1;
  let stats = { frameStats: { sent: 3000 } }; // Previous player's counters.
  const channel = { members: { size: 0, some: () => false } };
  const member = { voice: { channelId: null } };
  const durations = [];
  const music = {
    ws: { get stats() {
      if (!active?.startedAt || mode === 'stale') return stats;
      const elapsed = now - active.startedAt;
      const sample = Math.floor((elapsed + 10_000) / 60_000);
      if (sample !== sampleNumber) {
        sampleNumber = sample;
        stats = { uptime: now, players: 1, playingPlayers: 1,
          frameStats: mode === 'delayed' && sample >= 2 ? { sent: 3000, nulled: 0, deficit: 0 } : null };
      }
      return stats;
    } },
    players: {
      has: () => !!active,
      resolve: () => active,
      create() {
        const player = new EventEmitter();
        player.voice = {
          connected: false,
          connect() { this.connected = true; member.voice.channelId = 'development'; },
          disconnect() { this.connected = false; member.voice.channelId = null; },
        };
        player.setVolume = async () => {};
        player.play = async () => {
          player.startedAt = now;
          sampleNumber = -1;
          player.emit('trackStart');
        };
        player.api = { fetch: async () => ({ state: { position: now - player.startedAt, connected: true } }) };
        active = player;
        return player;
      },
      async destroy() { durations.push(now - active.startedAt); active = undefined; },
    },
  };
  const client = { user: { id: app }, music,
    channels: { fetch: async () => channel },
    guilds: { cache: new Map([[guild, { members: { me: member } }]]) },
  };
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync('docker/verify-music-providers.cjs', 'utf8'), {
    module, process: { env: { DEV_AUDIO_ONLY: 'true' } },
    Date: { now: () => now },
    setTimeout(callback, ms) { now += ms; callback(); },
    require(id) {
      if (id === 'node:module') return { createRequire: () => () => ({ default: async () => ['', [
        { sourceName: 'youtube', length: 214000, isStream: false, track: 'fixture' },
      ]] }) };
      return require(id);
    },
  });
  return { results: await module.exports(client), durations, active, member };
}

test('provider checks wait past 90 seconds for fresh full-minute frames', async () => {
  const { results, durations, active, member } = await checkProviders('delayed');
  for (const provider of ['youtube', 'spotify', 'youtube-reported', 'youtube-reported-long']) {
    assert.equal(results[provider].completed, true);
    assert.equal(results[provider].framesSent, 3000);
    assert.equal(results[provider].voiceConnected, true);
    assert.equal(results[provider].nodeFramesSent, 3000);
    assert.equal(results[provider].cleanedUp, true);
    assert.ok(results[provider].samples.some(sample => sample.elapsed >= 110_000 && sample.frameStats?.sent === 3000));
  }
  assert.ok(durations.every(duration => duration >= 110_000 && duration < 180_000));
  assert.equal(active, undefined);
  assert.equal(member.voice.channelId, null);
});

for (const mode of ['missing', 'stale']) {
  test(`provider checks reject ${mode} frame counters despite advancing playback`, async () => {
    const { results, durations, active } = await checkProviders(mode);
    for (const provider of ['youtube', 'spotify', 'youtube-reported', 'youtube-reported-long']) {
      assert.equal(results[provider].completed, false);
      assert.equal(results[provider].failure, 'provider-audio-frames');
      assert.equal(results[provider].cleanedUp, true);
    }
    assert.ok(durations.every(duration => duration === 180_000));
    assert.equal(active, undefined);
  });
}

for (const empty of [false, true]) test(`snapshot compatibility checks report ${empty ? 'missing' : 'loaded'} metadata without requesting audio`, async () => {
  const calls = [], module = { exports: {} };
  vm.runInNewContext(fs.readFileSync('docker/verify-youtube-compatibility.cjs', 'utf8'), {
    module, require, process: { env: { DEV_AUDIO_ONLY: 'true', DEV_MUSIC_PROVIDERS: 'false' } },
    async fetch(url) {
      calls.push(url);
      assert.ok(!url.includes('/stream/'));
      return { status: 200, json: async () => url.endsWith('/youtube')
        ? [{ refreshToken: 'fixture-refresh' }] : { access_token: 'fixture-access' } };
    },
  });
  const result = await module.exports({ user: { id: '734333321231859847' }, music: {
    loadTracks: async query => empty ? { loadType: 'NO_MATCHES', tracks: [] }
      : { loadType: query.startsWith('ytsearch:') ? 'SEARCH_RESULT' : 'TRACK_LOADED', tracks: [{ info: { sourceName: 'youtube' } }] },
    players: { create() { throw Error('Compatibility checks must not create a YouTube player'); } },
  } });
  assert.equal(result.completed, !empty);
  assert.equal(result.oauthRefreshHttpStatus, 200);
  if (empty) assert.equal(result.failure, 'metadata-no-matches');
  assert.equal(result.metadataChecks.length, empty ? 1 : 2);
  if (!empty) assert.deepEqual(Array.from(result.metadataChecks, check => check.kind), ['url', 'search']);
  assert.equal(result.youtubePlaybackTested, false);
  assert.equal(calls.length, 2);
  assert.equal(JSON.stringify(result).includes('fixture-'), false);
});
