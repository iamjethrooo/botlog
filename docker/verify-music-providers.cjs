// Mounted only by the development runner; excluded from application images.
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const req = createRequire('/app/packages/bot/dist/index.js');
const searchSong = req('/app/packages/bot/dist/lib/utils/music/searchSong.js').default;
const app = '734333321231859847', guild = '1223433266237935818', voice = '1223433266686595155';
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

module.exports = async function checkProviders(client, progress = () => {}) {
  assert.equal(process.env.DEV_AUDIO_ONLY, 'true');
  assert.equal(client.user.id, app);
  assert.deepEqual([...client.guilds.cache.keys()], [guild]);
  const music = client.music, channel = await client.channels.fetch(voice);
  const results = {};
  for (const [provider, query] of [
    ['youtube', 'Rick Astley Never Gonna Give You Up'],
    ['spotify', 'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT'],
    ['youtube-reported', 'https://www.youtube.com/watch?v=nYco9PZrNn4'],
    ['youtube-reported-long', 'https://www.youtube.com/watch?v=l60E1zvKhkc'],
  ]) {
    const result = results[provider] = { completed: false, stage: 'search', samples: [] };
    progress(results);
    let player, exception = false, started = false, framesSent = 0, startedAt = 0;
    let lastStats = music.ws.stats;
    try {
      assert.equal(channel.members.size, 0, 'Development voice channel must be empty');
      assert.equal(music.players.has(guild), false);
      const [, tracks] = await searchSong(query, client.user);
      assert.ok(tracks.length > 0, 'no-search-results');
      const track = tracks[0];
      assert.equal(track.sourceName, 'youtube');
      assert.ok(track.length > 90000 && !track.isStream);
      result.resolved = true;
      result.stage = 'voice';
      progress(results);
      player = music.players.create(guild);
      player.voice.connect(voice, { deafened: true });
      for (let i = 0; !player.voice.connected && i < 300; i++) await wait(100);
      assert.equal(player.voice.connected, true);
      await player.setVolume(5);
      player.once('trackStart', () => { started = true; startedAt = Date.now(); });
      player.once('trackException', () => { exception = true; });
      result.stage = 'playback';
      progress(results);
      await player.play(track.track);
      // Lavalink counts complete wall-clock minutes, then publishes at its
      // next stats tick. A healthy stream can take over 90 seconds to appear.
      // Keep the three-minute window and reject counters from a prior player.
      for (let i = 0; i < 1800; i++) {
        const stats = music.ws.stats;
        if (stats !== lastStats) {
          lastStats = stats;
          if (started && Date.now() - startedAt >= 5000) framesSent = stats?.frameStats?.sent || 0;
          result.samples.push({ elapsed: Date.now() - startedAt, uptime: stats?.uptime,
            players: stats?.players, playingPlayers: stats?.playingPlayers, frameStats: stats?.frameStats });
        }
        assert.equal(channel.members.some(member => member.id !== app), false, 'Development voice channel became occupied');
        assert.equal(exception, false, 'provider-track-exception');
        if (i % 100 === 0) {
          const state = await player.api.fetch();
          result.started = started;
          result.framesSent = framesSent;
          result.position = state.state.position;
          result.voiceConnected = state.state.connected;
          result.nodeFramesSent = music.ws.stats?.frameStats?.sent || 0;
          result.playerCurrent = music.players.resolve(guild) === player;
          progress(results);
        }
        assert.ok(music.players.resolve(guild) === player, 'provider-player-replaced');
        if (started && Date.now() - startedAt >= 61000 && framesSent > 0) break;
        await wait(100);
      }
      assert.ok(started && Date.now() - startedAt >= 61000 && framesSent > 0, 'provider-audio-frames');
      const state = await player.api.fetch();
      assert.ok(state.state.position > 3000 && state.state.connected);
      result.completed = true;
      result.framesSent = framesSent;
      result.position = state.state.position;
      result.voiceConnected = state.state.connected;
      result.nodeFramesSent = music.ws.stats?.frameStats?.sent || 0;
      result.positionAdvanced = true;
    } catch (error) {
      // Provider errors may carry HTTP credentials. Retain only controlled
      // assertion labels or the error class, never raw request/error objects.
      const label = error.message?.split('\n')[0];
      result.failure = error instanceof assert.AssertionError && /^[a-z-]+$/.test(label)
        ? label : error.name;
    } finally {
      if (player) { player.voice.disconnect(); await music.players.destroy(guild); }
      for (let i = 0; client.guilds.cache.get(guild).members.me.voice.channelId && i < 100; i++) await wait(100);
      result.cleanedUp = !music.players.has(guild) && !client.guilds.cache.get(guild).members.me.voice.channelId;
      progress(results);
      assert.ok(result.cleanedUp, 'Provider player cleanup failed');
    }
  }
  return results;
};
