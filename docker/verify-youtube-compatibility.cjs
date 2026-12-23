// Development-only probe: no YouTube audio stream is requested.
const assert = require('node:assert/strict');
module.exports = async function checkCompatibility(client) {
  assert.equal(process.env.DEV_AUDIO_ONLY, 'true');
  assert.equal(process.env.DEV_MUSIC_PROVIDERS, 'false');
  assert.equal(client.user.id, '734333321231859847');
  const base = 'http://lavalink:2333';
  const headers = { Authorization: 'development-audio-only' };
  const response = await fetch(base + '/youtube', { headers });
  assert.equal(response.status, 200);
  const tokens = await response.json();
  assert.ok(Array.isArray(tokens) && tokens.length > 0, 'Snapshot token-list response expected');
  const token = tokens.find(item => typeof item.refreshToken === 'string' && item.refreshToken.length);
  assert.ok(token, 'Snapshot TV refresh token was not loaded');
  const refreshed = await fetch(base + '/youtube/oauth/' + encodeURIComponent(token.refreshToken), { headers });
  assert.equal(refreshed.status, 200);
  const credentials = await refreshed.json();
  assert.ok(typeof credentials.access_token === 'string' && credentials.access_token.length);
  const report = { completed: false, oauthTokenLoaded: true, oauthRefreshHttpStatus: refreshed.status,
    metadataLoaded: false, youtubePlaybackTested: false, metadataChecks: [] };
  // The former dQw4w9WgXc fixture returns empty on both 1.18.2 and the
  // snapshot. Check independently verified URL and search paths instead.
  for (const [kind, query, expected] of [
    ['url', 'https://www.youtube.com/watch?v=nYco9PZrNn4', 'TRACK_LOADED'],
    ['search', 'ytsearch:Rick Astley Never Gonna Give You Up', 'SEARCH_RESULT'],
  ]) {
    const loaded = await client.music.loadTracks(query);
    report.metadataChecks.push({ kind, loadType: loaded.loadType, tracks: loaded.tracks.length });
    if (loaded.loadType === 'NO_MATCHES') return { ...report, failure: 'metadata-no-matches' };
    assert.equal(loaded.loadType, expected);
    assert.ok(loaded.tracks.length > 0);
    assert.ok(loaded.tracks.every(track => track.info.sourceName === 'youtube'));
  }
  return { ...report, completed: true, metadataLoaded: true };
};
