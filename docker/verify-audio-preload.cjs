// Development-only boundary. This file is excluded from application images.
if (process.argv[1] !== '/app/docker/bot-start.cjs') return;
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createServer } = require('node:http');
const req = require('node:module').createRequire('/app/packages/bot/dist/index.js');
const { REST, PermissionFlagsBits } = req('discord.js');
const framework = req('@sapphire/framework');
const app = '734333321231859847', guild = '1223433266237935818', voice = '1223433266686595155';
const audioOnly = process.env.DEV_AUDIO_ONLY === 'true';
assert.equal(process.env.GUILD_ID, guild);
assert.equal(Buffer.from(process.env.DISCORD_TOKEN.split('.')[0], 'base64').toString(), app);
assert.equal(process.env.LAVA_HOST, 'lavalink');
assert.equal(process.env.API_INTERNAL_URL, 'http://dashboard:3000');
assert.equal(process.env.REDIS_HOST, 'redis');
const evidence = { gatewayReady: false, coreReady: false, blockedDiscordWrites: 0,
  commandWrites: 0, commandErrors: [], expected: [], audio: { completed: false } };
const save = () => fs.writeFileSync('/tmp/bbc21-gateway-evidence.json', JSON.stringify(evidence));
let lastWrite = Date.now(), inFlight = 0, started = false;
const registered = new Set(), finishedRegistries = new Set();
const register = framework.ApplicationCommandRegistry.prototype.registerChatInputCommand;
framework.ApplicationCommandRegistry.prototype.registerChatInputCommand = function(...args) {
  const result = register.apply(this, args);
  const call = this.apiCalls.at(-1);
  assert.deepEqual([...this.guildIdsToFetch], [guild]);
  assert.deepEqual(call.registerOptions.guildIds, [guild], 'Registration must target only the development guild');
  evidence.expected.push(call.builtData); save();
  registered.add(this.commandName);
  return result;
};
const runAPICalls = framework.ApplicationCommandRegistry.prototype.runAPICalls;
framework.ApplicationCommandRegistry.prototype.runAPICalls = async function(...args) {
  try { return await runAPICalls.apply(this, args); }
  finally { if (registered.has(this.commandName)) finishedRegistries.add(this.commandName); }
};
const queueRequest = REST.prototype.queueRequest;
REST.prototype.queueRequest = async function(options) {
  const method = String(options.method).toUpperCase();
  if (method === 'GET') return queueRequest.call(this, options);
  if (!audioOnly && ['PATCH', 'POST'].includes(method) &&
      new RegExp(`^/applications/${app}/guilds/${guild}/commands(?:/\\d+)?$`).test(options.fullRoute)) {
    inFlight++; lastWrite = Date.now(); evidence.commandWrites++; save();
    try {
      const response = await queueRequest.call(this, options);
      if (!response.ok) evidence.commandErrors.push({ status: response.status, name: options.body?.name });
      return response;
    } catch (error) { evidence.commandErrors.push({ name: options.body?.name, kind: error.name }); throw error; }
    finally { inFlight--; lastWrite = Date.now(); save(); }
  }
  evidence.blockedDiscordWrites++; save();
  throw Error('Development smoke blocks unrelated Discord writes');
};

// Generate a six-second quiet melody locally. No third-party recording is used.
const rate = 48000, samples = rate * 6, wav = Buffer.alloc(44 + samples * 2);
wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32);
wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(samples * 2, 40);
const notes = [261.63, 329.63, 392, 523.25, 392, 329.63];
for (let i = 0; i < samples; i++) {
  const time = i / rate;
  const noteTime = time % 1;
  const envelope = Math.min(1, noteTime / 0.02, (1 - noteTime) / 0.05);
  const frequency = notes[Math.floor(time) % notes.length];
  wav.writeInt16LE(Math.round(Math.sin(noteTime * Math.PI * 2 * frequency) * 2000 * envelope), 44 + i * 2);
}
const server = createServer((request, response) => {
  if (request.url !== '/sample.wav') { response.writeHead(404); return response.end(); }
  response.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': wav.length }); response.end(wav);
}).listen(9000, '0.0.0.0');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, label, attempts = 100) {
  for (let i = 0; i < attempts; i++) { if (await check()) return; await wait(100); }
  throw Error(label);
}
async function audio(client) {
  evidence.audio.stage = 'session'; save();
  const music = client.music, channel = await client.channels.fetch(voice);
  assert.equal(channel.guildId, guild);
  assert.ok(channel.permissionsFor(client.user).has([PermissionFlagsBits.Connect, PermissionFlagsBits.Speak]));
  assert.equal(channel.members.size, 0, 'Use an empty development voice channel');
  assert.equal(music.players.has(guild), false);
  await until(() => music.ws.active && music.ws.session, 'audio-session', 600);
  const info = await music.api.info();
  assert.equal(info.version.major, 4); assert.ok(info.version.minor >= 2);
  assert.ok(info.sourceManagers.includes('http'));
  evidence.audio.stage = 'load'; save();
  const loaded = await music.loadTracks('http://bot:9000/sample.wav');
  assert.equal(loaded.loadType, 'TRACK_LOADED'); assert.equal(loaded.tracks.length, 1);
  assert.ok(loaded.tracks[0].info.length > 0 && loaded.tracks[0].info.length <= 10000);
  const searchSong = req('/app/packages/bot/dist/lib/utils/music/searchSong.js').default;
  const [, songs] = await searchSong('http://bot:9000/sample.wav', client.user);
  assert.equal(songs.length, 1);
  assert.equal(songs[0].sourceName, 'http');
  const track = songs[0].track;
  let player, keepPlaying = false;
  try {
    evidence.audio.stage = 'voice'; save();
    player = music.players.create(guild);
    player.voice.connect(voice, { deafened: true });
    await until(() => player.voice.connected, 'voice-connection', 300);
    assert.equal(player.voice.channelId, voice);
    const state = await player.api.fetch();
    assert.equal(state.voice.channelId, voice); assert.equal(state.state.connected, true);
    evidence.audio.stage = 'play'; save();
    await player.setVolume(20);
    let started = false, finished = false, completedSamples = 0;
    keepPlaying = true;
    player.once('trackStart', () => { started = true; });
    player.on('trackEnd', (_track, reason) => {
      if (reason !== 'finished') return;
      completedSamples++;
      if (keepPlaying) void player.play(track).catch(() => {
        evidence.audio.repeatFailed = true; save();
      });
      else finished = true;
    });
    player.once('trackException', () => { evidence.audio.trackException = true; save(); });
    await player.play(track);
    await until(() => started, 'track-start');
    evidence.audio.stage = 'controls'; save();
    await wait(1200);
    await player.pause(true); assert.equal((await player.api.fetch()).paused, true);
    await player.seek(500); await player.setFilters({ timescale: { speed: 1, pitch: 1, rate: 1 } });
    await player.pause(false); assert.equal((await player.api.fetch()).paused, false);
    await wait(1000);
    // REST omits frameStats. WebSocket counters require a complete minute of
    // continuous playback. Repeat the short file until that measured sample
    // arrives, then let the last repetition finish normally (at most 3 minutes).
    evidence.audio.stage = 'frames'; save();
    await until(() => {
      assert.equal(channel.members.some(member => member.id !== app), false, 'Development voice channel became occupied');
      return music.ws.stats?.frameStats?.sent > 0;
    }, 'audio-frames', 1800);
    const stats = music.ws.stats;
    keepPlaying = false;
    await until(() => finished, 'track-finish', 100);
    evidence.audio = { completed: true, version: info.version.semver, connected: true,
      channelId: voice, started, finished, framesSent: stats.frameStats.sent,
      source: 'http', throughSearchSong: true, fixture: 'locally generated melody',
      completedSamples, pauseResumeSeekFilters: true, humanListening: 'Not requested; automated checks only' };
  } finally {
    keepPlaying = false;
    if (player) { player.voice.disconnect(); await music.players.destroy(guild); }
    await until(() => !client.guilds.cache.get(guild).members.me.voice.channelId, 'voice-cleanup');
    assert.equal(music.players.has(guild), false);
    evidence.audio.cleanedUp = true; server.close(); save();
  }
}
const timer = setInterval(async () => {
  const client = framework.container.client;
  if (!client?.isReady()) return;
  assert.equal(client.user.id, app); assert.deepEqual([...client.guilds.cache.keys()], [guild]);
  evidence.gatewayReady = true;
  evidence.coreReady = client.startupReady && client.music.queues.redis.status === 'ready';
  if (evidence.coreReady && !started) {
    started = true;
    try {
      await audio(client);
      if (process.env.DEV_YOUTUBE_COMPATIBILITY === 'true') {
        evidence.compatibility = await require('/app/verify-youtube-compatibility.cjs')(client);
        save();
      }
      if (process.env.DEV_MUSIC_PROVIDERS === 'true')
        evidence.providers = await require('/app/verify-music-providers.cjs')(client, providers => {
          evidence.providers = providers; save();
        });
    }
    catch (error) { evidence.audio.failure = error instanceof assert.AssertionError ? error.message : error.message?.match(/^[a-z-]+$/)?.[0] || error.name; }
    evidence.audioChecked = true; save();
  }
  evidence.registrationSettled = registered.size > 0 && finishedRegistries.size === registered.size && inFlight === 0;
  evidence.completed = evidence.audioChecked && evidence.registrationSettled && Date.now() - lastWrite > 1000;
  save();
}, 1000);
timer.unref(); save();
