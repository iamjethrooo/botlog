# YouTube playlist metadata fix

The production YouTube plugin revision
`aec0f81f607d3a1a74065255d8b2e5557854cbe0` expects the older
`playlistVideoListRenderer` response. YouTube can now return playlist videos as
`lockupViewModel` entries and pagination as `continuationItemViewModel`.
`playlist-metadata.patch` adds those formats while retaining the older format.

The patch reads video IDs, titles, channel names, duration badges and continuation
tokens. It preserves playlist order and skips incomplete entries, other content
types, and entries without a finite duration. It does not add live or upcoming
videos to a playlist. Positive playlist page limits still apply. The updated
candidate treats `youtubePlaylistLoadLimit: 0` as a request to continue until the
playlist ends, and rejects repeated continuation tokens instead of looping.

This is a local patch for that exact plugin revision, rather than a new upstream
release. It is prepared and verified separately from production deployment.
The tested candidate was deployed on 24 December 2026; production metadata loading
returned 600 tracks, and the bot reconnected automatically without restarting.
The deployed JAR's SHA-256 is
`5c2c6857b3ce68574a14d1f082a12f46841c3e74760aa5ac066f1a2e91964c6d`.
The previous plugin and runtime record remain available for rollback.

The complete-playlist update was deployed on 24 December 2026 with
`youtubePlaylistLoadLimit: 0`. Production loaded 783 available tracks and the bot
reconnected without restarting. The previous six-page plugin and configuration
are retained for rollback. Its isolated metadata verification
returned **783 available tracks across nine pages** for the reported playlist and
confirmed that the final page had no continuation token. Its JAR's SHA-256 is
`76ac3dc136e829d83553a2c24999d8721fd0bfc625bb4c315f289ec1c9ee5f71`.

To enable complete imports, deploy a newly built plugin containing this updated
patch and set the following in its private `application.yml`:

```yaml
lavalink:
  server:
    youtubePlaylistLoadLimit: 0
```

This zero setting is defined by this updated patch. Do not apply it to the
previous plugin, which would load only the first page. Positive values preserve
the old page cap, including the default of six. Full imports can take longer and
use more memory; unavailable, private, deleted, live and upcoming entries remain
excluded. The import returns only after all pages load; pagination failures
return an error rather than reporting a successful complete import.

## Build and offline verification

Use Node.js, Git and a JDK (verified with JDK 21). Supply:

- The official [source archive for the pinned revision](https://codeload.github.com/lavalink-devs/youtube-source/zip/aec0f81f607d3a1a74065255d8b2e5557854cbe0), extracted without edits.
- The original reviewed plugin JAR, SHA-256
  `a2c1f0b9f56046e976f9b5065032be50e7aff43a12fba4c9a24f78782a9218a4`.
- `Lavalink.jar` from the reviewed Lavalink 4.2.2 image
  `ghcr.io/lavalink-devs/lavalink@sha256:87ae53e60dc147c9dddb28e126ce503a26bc8d1477ed8d99543614677882afff`.
  The JAR's SHA-256 is
  `8cb801e591072c3689fafd71ccf571a95a4ead3cc35dfc045e157d763d89119a`.

Keep downloaded sources, JARs and build output in an ignored/private directory.
The following PowerShell example uses the existing local artifact layout; the
output directory must not already exist:

```powershell
node docker/youtube-playlist/build.cjs `
  --source docs/private/playlist-parser-source/youtube-source-aec0f81f607d3a1a74065255d8b2e5557854cbe0 `
  --plugin docs/private/music-oauth-development/youtube-plugin-aec0f81f607d3a1a74065255d8b2e5557854cbe0.jar `
  --lavalink docs/private/playlist-parser-source/Lavalink.jar `
  --output docs/private/playlist-parser-build-new `
  --java-home 'C:/Program Files/Java/jdk-21'
```

The script checks input hashes, copies the two metadata source files, applies the
patch outside the enclosing repository's Git discovery, and compiles those files
against the existing plugin and Lavalink libraries. It overlays their two class
entries on a copy of the original plugin. It does not rebuild other plugin code.

`PlaylistParserTest.java` runs offline checks for old and new playlist layouts,
track order, durations, missing fields, unavailable entries, channel fallback,
both continuation formats and playlist errors. It also verifies complete loading,
positive page limits and rejection of repeated continuation tokens, for 36
parser assertions in total. It compares every JAR entry
with the original: only `Web.class` and `NonMusicClient.class` may differ.
The output includes the candidate JAR and `build-report.json` with its checksum.
No account, network connection or audio player is used by these tests.

## Verify a real playlist's metadata

Docker Desktop's `desktop-linux` context must contain the pinned Lavalink image.
This command creates a disposable container, uses only `WEB`, disables playback,
and supplies no account credentials. It publishes no ports and does not join the
production network. It requests playlist metadata through `/v4/loadtracks` and
compares returned IDs, titles, authors, durations and order against every loaded
response page. It removes its container after the check. Reports and its small
configuration directory remain next to the requested private report file.

```powershell
node docker/youtube-playlist/verify.cjs `
  docs/private/playlist-parser-build-new/youtube-plugin-aec0f81f607d3a1a74065255d8b2e5557854cbe0-playlist-fix.jar `
  'https://www.youtube.com/playlist?list=PLhZqm6oOykiewzZZNAc4e9Z2MW9QXCfJX' `
  docs/private/playlist-parser-verification-new.json
```

The report file must not already exist. The check expects a normal `PL` playlist
with more than six pages, so it can verify removal of the former cap. It uses
`youtubePlaylistLoadLimit: 0` and checks that the final page has no remaining
continuation. This playlist returned **783 available tracks across nine pages**.
This proves complete available metadata loading and ordering; audio playback is
not exercised.

## Production rollout

Deployment requires separate approval. Preserve the original plugin and private
runtime configuration, copy the tested candidate to a new private runtime path,
and update `LAVALINK_YOUTUBE_PLUGIN_FILE` to that file. Restart only the audio
service through the established rollout. The existing `TV` playback account,
`WEB` metadata settings can remain as configured. For complete imports, update
the private page limit to zero together with the new plugin; preserve the
previous configuration for rollback. Record the
candidate checksum because the plugin's upstream version string stays the same.

Rollback restores the previous plugin mount and page limit and restarts Lavalink. No database
migration or bot image rebuild is required for this parser fix. A metadata check
does not verify audio playback or continuity during a Lavalink restart.
