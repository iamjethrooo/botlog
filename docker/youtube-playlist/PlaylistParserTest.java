import com.sedmelluq.discord.lavaplayer.tools.JsonBrowser;
import com.sedmelluq.discord.lavaplayer.track.AudioTrack;
import dev.lavalink.youtube.YoutubeAudioSourceManager;
import dev.lavalink.youtube.clients.Web;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.Arrays;
import java.util.Enumeration;
import java.util.HashSet;
import java.util.Set;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import com.sedmelluq.discord.lavaplayer.tools.FriendlyException;
import com.sedmelluq.discord.lavaplayer.tools.io.HttpInterface;
import com.sedmelluq.discord.lavaplayer.track.AudioPlaylist;
import dev.lavalink.youtube.clients.ClientConfig;
import org.apache.http.client.methods.HttpPost;

/** Offline metadata tests. No HTTP request, player, Discord session or audio stream. */
public class PlaylistParserTest extends Web {
    private int assertions;

    private void equal(Object expected, Object actual) {
        assertions++;
        if (!Objects.equals(expected, actual)) {
            throw new AssertionError("Expected " + expected + ", got " + actual);
        }
    }

    private static String lockup(String id, String duration) {
        return "{\"lockupViewModel\":{\"contentId\":\"" + id + "\","
            + "\"contentType\":\"LOCKUP_CONTENT_TYPE_VIDEO\","
            + "\"metadata\":{\"lockupMetadataViewModel\":{\"title\":{\"content\":\"Example video\"},"
            + "\"metadata\":{\"contentMetadataViewModel\":{\"metadataRows\":[{\"metadataParts\":["
            + "{\"text\":{\"content\":\"Example channel\"}}]}]}}}},"
            + "\"contentImage\":{\"thumbnailViewModel\":{\"overlays\":[{\"thumbnailBottomOverlayViewModel\":{"
            + "\"badges\":[{\"thumbnailBadgeViewModel\":{\"text\":\"" + duration + "\"}}]}}]}}}}";
    }

    private static String page(String entries) {
        return "{\"contents\":{\"twoColumnBrowseResultsRenderer\":{\"tabs\":[{\"tabRenderer\":{"
            + "\"content\":{\"sectionListRenderer\":{\"contents\":[{\"itemSectionRenderer\":{\"contents\":["
            + entries + "]}}]}}}}]}}}";
    }

    private static String continuation(String token) {
        return "{\"continuationItemViewModel\":{\"continuationCommand\":{\"innertubeCommand\":{"
            + "\"continuationCommand\":{\"token\":\"" + token + "\"}}}}}";
    }

    private static class PagedWeb extends Web {
        private final boolean repeatToken;
        private int pages = 1;

        PagedWeb(int limit, boolean repeatToken) {
            setPlaylistPageCount(limit);
            this.repeatToken = repeatToken;
        }

        @Override
        public ClientConfig getBaseClientConfig(HttpInterface http) {
            return new ClientConfig().withClientName("WEB");
        }

        @Override
        protected JsonBrowser loadPlaylistResult(HttpInterface http, String playlistId) {
            try {
                String initial = page(lockup("aaaaaaaaaaa", "1:00") + "," + continuation("page-2"));
                return JsonBrowser.parse(initial.substring(0, initial.length() - 1)
                    + ",\"metadata\":{\"playlistMetadataRenderer\":{\"title\":\"Offline playlist\"}}}");
            } catch (Exception error) { throw new RuntimeException(error); }
        }

        @Override
        protected JsonBrowser loadJsonResponse(HttpInterface http, HttpPost request, String context) {
            pages++;
            String entries = lockup("bbbbbbbbbbb", "1:00");
            if (pages < 9) entries += "," + continuation(repeatToken ? "page-2" : "page-" + (pages + 1));
            try {
                return JsonBrowser.parse("{\"onResponseReceivedActions\":[{\"appendContinuationItemsAction\":{"
                    + "\"continuationItems\":[" + entries + "]}}]}");
            } catch (Exception error) { throw new RuntimeException(error); }
        }
    }

    private List<AudioTrack> tracks(String json, YoutubeAudioSourceManager source) throws Exception {
        List<AudioTrack> tracks = new ArrayList<>();
        extractPlaylistTracks(JsonBrowser.parse(json), tracks, source);
        return tracks;
    }

    private void run() throws Exception {
        YoutubeAudioSourceManager source = new YoutubeAudioSourceManager(false, this);
        try {
            String first = lockup("aaaaaaaaaaa", "4:56");
            String second = lockup("bbbbbbbbbbb", "1:02:03");
            JsonBrowser initial = extractPlaylistVideoList(JsonBrowser.parse(page(first + "," + second)));
            List<AudioTrack> parsed = new ArrayList<>();
            extractPlaylistTracks(initial, parsed, source);
            equal(2, parsed.size());
            equal("aaaaaaaaaaa", parsed.get(0).getIdentifier());
            equal("bbbbbbbbbbb", parsed.get(1).getIdentifier());
            equal("Example video", parsed.get(0).getInfo().title);
            equal("Example channel", parsed.get(0).getInfo().author);
            equal(296000L, parsed.get(0).getDuration());
            equal(3723000L, parsed.get(1).getDuration());
            equal(false, parsed.get(0).getInfo().isStream);
            equal(0, tracks("[" + lockup("ccccccccccc", "LIVE") + "]", source).size());
            equal(0, tracks("[" + first.replace("LOCKUP_CONTENT_TYPE_VIDEO", "LOCKUP_CONTENT_TYPE_PLAYLIST") + "]", source).size());
            equal(0, tracks("[" + first.replace("aaaaaaaaaaa", "invalid") + "]", source).size());
            equal(0, tracks("[" + first.replace("Example video", "") + "]", source).size());
            equal(0, tracks("[{\"lockupViewModel\":{}},{\"unrelatedRenderer\":{}}]", source).size());
            equal("Unknown artist", tracks("[" + first.replace("metadataRows", "missingRows") + "]", source).get(0).getInfo().author);

            String legacy = "{\"playlistVideoRenderer\":{\"isPlayable\":true,\"videoId\":\"ddddddddddd\","
                + "\"title\":{\"runs\":[{\"text\":\"Legacy video\"}]},"
                + "\"shortBylineText\":{\"runs\":[{\"text\":\"Legacy channel\"}]},\"lengthSeconds\":\"120\"}}";
            parsed = tracks("[" + first + "," + legacy + "," + second + "]", source);
            equal(3, parsed.size());
            equal("ddddddddddd", parsed.get(1).getIdentifier());
            equal(120000L, parsed.get(1).getDuration());
            initial = extractPlaylistVideoList(JsonBrowser.parse(page("{\"playlistVideoListRenderer\":{\"contents\":[" + legacy + "]}}")));
            parsed = new ArrayList<>();
            extractPlaylistTracks(initial, parsed, source);
            equal(1, parsed.size());
            equal("Legacy video", parsed.get(0).getInfo().title);

            String modernToken = "{\"continuationItemViewModel\":{\"continuationCommand\":{\"innertubeCommand\":{"
                + "\"continuationCommand\":{\"token\":\"next-modern\"}}}}}";
            initial = extractPlaylistVideoList(JsonBrowser.parse(page(first + "," + modernToken)));
            equal("next-modern", extractPlaylistContinuationToken(initial));
            equal("next-modern", extractPlaylistContinuationToken(JsonBrowser.parse("[" + modernToken + "]")));
            String legacyToken = "{\"continuationItemRenderer\":{\"continuationEndpoint\":{"
                + "\"continuationCommand\":{\"token\":\"next-legacy\"}}}}";
            equal("next-legacy", extractPlaylistContinuationToken(JsonBrowser.parse("{\"contents\":[" + legacyToken + "]}")));
            String executorToken = "{\"continuationItemRenderer\":{\"continuationEndpoint\":{\"commandExecutorCommand\":{"
                + "\"commands\":[{}, {\"continuationCommand\":{\"token\":\"next-executor\"}}]}}}}";
            equal("next-executor", extractPlaylistContinuationToken(JsonBrowser.parse("[" + executorToken + "]")));
            equal(null, extractPlaylistContinuationToken(JsonBrowser.parse("[" + first + "]")));
            JsonBrowser continuation = extractPlaylistContinuationVideos(JsonBrowser.parse("{\"onResponseReceivedActions\":[{"
                + "\"appendContinuationItemsAction\":{\"continuationItems\":[" + second + "]}}]}"));
            parsed = new ArrayList<>();
            extractPlaylistTracks(continuation, parsed, source);
            equal(1, parsed.size());
            equal("bbbbbbbbbbb", parsed.get(0).getIdentifier());
            equal("Playlist title", extractPlaylistName(JsonBrowser.parse("{\"metadata\":{\"playlistMetadataRenderer\":{\"title\":\"Playlist title\"}}}")));
            equal("Unavailable playlist", extractPlaylistError(JsonBrowser.parse("{\"alerts\":[{\"alertRenderer\":{\"type\":\"ERROR\",\"text\":{\"simpleText\":\"Unavailable playlist\"}}}]}")));
            PagedWeb unlimited = new PagedWeb(0, false);
            AudioPlaylist full = (AudioPlaylist) unlimited.loadPlaylist(source, null, "PLoffline", null);
            equal(9, unlimited.pages);
            equal(9, full.getTracks().size());
            PagedWeb capped = new PagedWeb(6, false);
            equal(6, ((AudioPlaylist) capped.loadPlaylist(source, null, "PLoffline", null)).getTracks().size());
            equal(6, capped.pages);
            PagedWeb firstPage = new PagedWeb(1, false);
            equal(1, ((AudioPlaylist) firstPage.loadPlaylist(source, null, "PLoffline", null)).getTracks().size());
            equal(1, firstPage.pages);
            PagedWeb repeated = new PagedWeb(0, true);
            boolean rejectedRepeatedToken = false;
            try { repeated.loadPlaylist(source, null, "PLoffline", null); }
            catch (FriendlyException error) { rejectedRepeatedToken = error.getMessage().contains("repeated a continuation token"); }
            equal(true, rejectedRepeatedToken);
            equal(2, repeated.pages);
            System.out.println("Playlist metadata parser: " + assertions + " assertions passed.");
        } finally {
            source.shutdown();
        }
    }

    public static void main(String[] args) throws Exception {
        PlaylistParserTest test = new PlaylistParserTest();
        test.run();
        test.verifyArchive(args[0], args[1]);
    }

    private static byte[] contents(ZipFile zip, ZipEntry entry) throws Exception {
        try (InputStream input = zip.getInputStream(entry); ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int count;
            while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
            return output.toByteArray();
        }
    }

    private void verifyArchive(String originalFile, String candidateFile) throws Exception {
        Set<String> expected = new HashSet<>(Arrays.asList(
            "dev/lavalink/youtube/clients/Web.class",
            "dev/lavalink/youtube/clients/skeleton/NonMusicClient.class"));
        Set<String> changed = new HashSet<>();
        try (ZipFile original = new ZipFile(originalFile); ZipFile candidate = new ZipFile(candidateFile)) {
            equal(original.size(), candidate.size());
            Enumeration<? extends ZipEntry> entries = original.entries();
            while (entries.hasMoreElements()) {
                ZipEntry entry = entries.nextElement();
                ZipEntry updated = candidate.getEntry(entry.getName());
                if (updated == null) throw new AssertionError("Missing plugin entry: " + entry.getName());
                if (!Arrays.equals(contents(original, entry), contents(candidate, updated))) changed.add(entry.getName());
            }
        }
        equal(expected, changed);
        System.out.println("Plugin integrity: only the two patched class entries differ.");
    }
}
