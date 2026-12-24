export function youtubeQuery(query: string): { query: string; playlist: boolean } {
  try {
    const url = new URL(query.trim());
    const hosts = ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be', 'www.youtu.be'];
    const list = url.searchParams.get('list');
    if (['http:', 'https:'].includes(url.protocol) && hosts.includes(url.hostname) &&
        list && /^[A-Za-z0-9_-]{1,200}$/.test(list)) {
      return { query: `https://www.youtube.com/playlist?list=${encodeURIComponent(list)}`, playlist: true };
    }
    const video = url.searchParams.get('v');
    if (['http:', 'https:'].includes(url.protocol) && url.hostname === 'music.youtube.com' &&
        url.pathname === '/watch' && video && /^[A-Za-z0-9_-]{11}$/.test(video)) {
      return { query: `https://www.youtube.com/watch?v=${video}`, playlist: false };
    }
  } catch { /* Search text is not a URL. */ }
  return { query: query.trim(), playlist: false };
}
