import { container } from '@sapphire/framework';
import { SpotifyItemType } from '@lavaclient/spotify';
import { Song } from '../queue/Song';
import type { User } from 'discord.js';
import { escapeMarkdown } from 'discord.js';
import { youtubeQuery } from './youtubeQuery';

export default async function searchSong(
  query: string,
  user: User
): Promise<[string, Song[]]> {
  const { client } = container;
  let tracks: Song[] = [];
  let response;
  let displayMessage = '';
  const { avatar, defaultAvatarURL, id, username } = user;

  if (/^https?:\/\/(?:open\.)?spotify\.com\//i.test(query)) {
    if (!process.env.SPOTIFY_CLIENT_ID || !process.env.SPOTIFY_CLIENT_SECRET)
      return ['Spotify search is not configured. Use a track URL or search text.', []];
    const item = await client.music.spotify.load(query);
    switch (item?.type) {
      case SpotifyItemType.Track:
        const track = await item.resolveYoutubeTrack();
        tracks = [
          new Song(track, Date.now(), {
            avatar,
            defaultAvatarURL,
            id,
            name: username
          })
        ];
        displayMessage = `Queued track [**${item.name}**](${query}).`;
        break;
      case SpotifyItemType.Artist:
        response = await item.resolveYoutubeTracks();
        response.forEach(track =>
          tracks.push(
            new Song(track, Date.now(), {
              avatar,
              defaultAvatarURL,
              id,
              name: username
            })
          )
        );
        displayMessage = `Queued the **Top ${tracks.length} tracks** for [**${item.name}**](${query}).`;
        break;
      case SpotifyItemType.Album:
      case SpotifyItemType.Playlist:
        response = await item.resolveYoutubeTracks();
        response.forEach(track =>
          tracks.push(
            new Song(track, Date.now(), {
              avatar,
              defaultAvatarURL,
              id,
              name: username
            })
          )
        );
        displayMessage = `Queued **${
          tracks.length
        } tracks** from ${SpotifyItemType[item.type].toLowerCase()} [**${
          item.name
        }**](${query}).`;
        break;
      default:
        displayMessage = ":x: Couldn't find what you were looking for :(";
        return [displayMessage, tracks];
    }
    return [displayMessage, tracks];
  } else {
    const normalized = youtubeQuery(query);
    const results = await client.music.loadTracks(
      /^https?:\/\//i.test(normalized.query) ? normalized.query : `ytsearch:${normalized.query}`
    );

    switch (results.loadType) {
      case 'LOAD_FAILED':
        return ['The audio provider could not load this request. Try again shortly.', []];
      case 'NO_MATCHES':
        displayMessage = normalized.playlist
          ? 'This playlist is empty, private, or unavailable to the audio server. Try an accessible playlist link.'
          : 'No tracks found. Try a different title, artist, or track link.';
        return [displayMessage, tracks];
      case 'PLAYLIST_LOADED':
        if (!results.tracks.length) return ['No available tracks were returned for this playlist.', []];
        results.tracks.forEach((track: any) =>
          tracks.push(
            new Song(track, Date.now(), {
              avatar,
              defaultAvatarURL,
              id,
              name: username
            })
          )
        );
        displayMessage = `Added **${tracks.length} available tracks** from playlist **${escapeMarkdown(results.playlistInfo.name.slice(0, 100)) || 'YouTube playlist'}** in playlist order.`;
        break;
      case 'TRACK_LOADED':
      case 'SEARCH_RESULT':
        const [track] = results.tracks;
        if (!track) return ['No tracks found. Try a different title or link.', []];
        tracks = [
          new Song(track, Date.now(), {
            avatar,
            defaultAvatarURL,
            id,
            name: username
          })
        ];
        const title = escapeMarkdown(track.info.title.slice(0, 150));
        displayMessage = track.info.uri && /^https?:\/\/[^\s)]+$/.test(track.info.uri) && track.info.uri.length <= 250
          ? `Queued [**${title}**](${track.info.uri}).` : `Queued **${title}**.`;
        break;
    }

    return [displayMessage, tracks];
  }
}
