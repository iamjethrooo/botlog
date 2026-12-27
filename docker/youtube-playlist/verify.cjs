// Metadata-only integration check; never creates a player or requests an audio stream.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');

const [pluginArgument, playlistArgument, reportArgument] = process.argv.slice(2);
if (!pluginArgument || !playlistArgument || !reportArgument) {
  throw Error('Usage: node verify.cjs CANDIDATE.jar PLAYLIST_URL NEW_REPORT.json');
}
const plugin = path.resolve(pluginArgument);
const reportFile = path.resolve(reportArgument);
assert.ok(!fs.existsSync(reportFile), 'Refusing to overwrite an existing report');
const url = new URL(playlistArgument);
assert.equal(url.protocol, 'https:');
assert.ok(['www.youtube.com', 'youtube.com', 'music.youtube.com'].includes(url.hostname));
const playlistId = url.searchParams.get('list');
assert.match(playlistId || '', /^PL[A-Za-z0-9_-]{1,198}$/);
const identifier = 'https://www.youtube.com/playlist?list=' + encodeURIComponent(playlistId);
const sha256 = createHash('sha256').update(fs.readFileSync(plugin)).digest('hex');
const build = JSON.parse(fs.readFileSync(path.join(path.dirname(plugin), 'build-report.json'), 'utf8'));
assert.equal(build.sha256, sha256, 'Candidate does not match the tested build report');
assert.equal(build.parserTests, 'passed');
const name = 'botlog-playlist-check-' + randomUUID().slice(0, 8);
const work = fs.mkdtempSync(path.join(path.dirname(reportFile), 'playlist-check-'));
const configFile = path.join(work, 'application.yml');
const pageLimit = 0; // Patched plugin: zero loads until YouTube provides no continuation.
fs.writeFileSync(configFile, JSON.stringify({
  server: { port: 2333, address: '0.0.0.0' },
  lavalink: { server: { password: 'isolated-playlist-check', youtubePlaylistLoadLimit: pageLimit,
    sources: { youtube: false, soundcloud: false, bandcamp: false, twitch: false, vimeo: false, nico: false, http: false, local: false } } },
  plugins: { youtube: { enabled: true, allowSearch: true, clients: ['WEB'], clientOptions: { WEB: { playback: false } } } },
  logging: { level: { root: 'WARN', 'dev.lavalink.youtube.clients.skeleton.NonMusicClient': 'TRACE' } },
}, null, 2));
function docker(args) {
  return execFileSync('docker', ['--context', 'desktop-linux', ...args], { encoding: 'utf8', windowsHide: true,
    timeout: 150000, maxBuffer: 96 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}
function request(endpoint) {
  return docker(['exec', name, 'curl', '--fail', '--silent', '--max-time', '120',
    '-H', 'Authorization: isolated-playlist-check', 'http://127.0.0.1:2333' + endpoint]);
}
function expectedTracks(node, tracks) {
  if (!node || typeof node !== 'object') return;
  if (node.lockupViewModel) {
    const lockup = node.lockupViewModel;
    const overlays = lockup.contentImage?.thumbnailViewModel?.overlays || [];
    const duration = overlays.flatMap(overlay => overlay.thumbnailBottomOverlayViewModel?.badges || [])
      .map(badge => badge.thumbnailBadgeViewModel?.text).find(text => /^[0-9]+(?::[0-9]{2}){1,2}$/.test(text || ''));
    if (lockup.contentType === 'LOCKUP_CONTENT_TYPE_VIDEO' && duration) {
      const metadata = lockup.metadata.lockupMetadataViewModel;
      tracks.push({ id: lockup.contentId, title: metadata.title.content,
        author: metadata.metadata?.contentMetadataViewModel?.metadataRows?.[0]?.metadataParts?.[0]?.text?.content || 'Unknown artist',
        length: duration.split(':').reduce((seconds, part) => seconds * 60 + Number(part), 0) * 1000 });
    }
    return;
  }
  for (const value of Object.values(node)) expectedTracks(value, tracks);
}
const report = { playlistUrl: identifier, sha256, configuredPageLimit: pageLimit, playbackTested: false,
  audioRequested: false, productionChanged: false, completed: false };
let created = false;
(async () => {
  try {
    docker(['run', '-d', '--name', name, '--label', 'botlog.playlist-parser-check=true',
      '-e', 'JAVA_TOOL_OPTIONS=-Xmx384M', '--mount', `type=bind,source=${configFile},target=/opt/Lavalink/application.yml,readonly`,
      '--mount', `type=bind,source=${plugin},target=/opt/Lavalink/plugins/youtube-plugin.jar,readonly`,
      'ghcr.io/lavalink-devs/lavalink@sha256:87ae53e60dc147c9dddb28e126ce503a26bc8d1477ed8d99543614677882afff']);
    created = true;
    let ready = false;
    for (let attempt = 0; attempt < 45; attempt++) {
      try { request('/version'); ready = true; break; } catch { await new Promise(resolve => setTimeout(resolve, 1000)); }
    }
    assert.ok(ready, 'Disposable Lavalink did not become ready');
    const result = JSON.parse(request('/v4/loadtracks?identifier=' + encodeURIComponent(identifier)));
    assert.equal(result.loadType, 'playlist', 'Expected playlist metadata');
    assert.ok(result.data.info.name);
    const tracks = result.data.tracks;
    assert.ok(tracks.length > 100, 'Expected pagination beyond the first page');
    assert.ok(tracks.every(track => track.encoded && track.info.sourceName === 'youtube' && !track.info.isStream));
    const pages = docker(['logs', name]).split('\n').filter(line => line.includes('(playlist response) {'))
      .map(line => JSON.parse(line.slice(line.indexOf('(playlist response) ') + '(playlist response) '.length)));
    assert.ok(pages.length > 6, 'Expected pagination beyond the former six-page limit');
    const finalTokens = [];
    function findTokens(node) {
      if (!node || typeof node !== 'object') return;
      if (node.continuationCommand?.token) finalTokens.push(node.continuationCommand.token);
      for (const value of Object.values(node)) findTokens(value);
    }
    findTokens(pages[pages.length - 1]);
    assert.equal(finalTokens.length, 0, 'Final response must have no remaining continuation');
    const expected = [];
    pages.forEach(page => expectedTracks(page, expected));
    assert.deepEqual(tracks.map(track => ({ id: track.info.identifier, title: track.info.title,
      author: track.info.author, length: track.info.length })), expected,
    'Returned tracks must preserve metadata and order across every loaded page');
    Object.assign(report, { loadType: result.loadType, tracks: tracks.length, pages: pages.length,
      orderAndMetadataVerified: true, playlistEndReached: true, completed: true });
  } finally {
    if (created) {
      const [container] = JSON.parse(docker(['inspect', name]));
      assert.equal(container.Config.Labels['botlog.playlist-parser-check'], 'true');
      docker(['rm', '-f', name]);
      report.cleanedUp = true;
    }
    fs.writeFileSync(reportFile, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    console.log(JSON.stringify(report));
  }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
