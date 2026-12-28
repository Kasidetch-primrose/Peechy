/**
 * YouTube links (shared by the browser and the server). Only YouTube is accepted for outside
 * video: other sites may block embedding or track players.
 */

const ID_RE = /^[A-Za-z0-9_-]{11}$/;

const WATCH_HOSTS = new Set([
	'youtube.com',
	'www.youtube.com',
	'm.youtube.com',
	'music.youtube.com',
	'youtube-nocookie.com',
	'www.youtube-nocookie.com'
]);

/** Path prefixes that are followed by the video id. */
const ID_PATHS = ['/shorts/', '/embed/', '/live/', '/v/'];

/**
 * The 11-character video id of a YouTube link, or null if it is not one.
 * Accepts youtube.com/watch?v=…, youtu.be/…, /shorts/…, /embed/…, /live/…, the m. and music.
 * hosts, and a bare id.
 */
export function parseYoutubeId(input: string): string | null {
	const text = input.trim();
	if (ID_RE.test(text)) return text;

	let url: URL;
	try {
		url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
	} catch {
		return null;
	}
	if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
	const host = url.hostname.toLowerCase();

	let id: string | null = null;
	if (host === 'youtu.be') {
		id = url.pathname.split('/')[1] ?? null;
	} else if (WATCH_HOSTS.has(host)) {
		if (url.pathname === '/watch') id = url.searchParams.get('v');
		else {
			const prefix = ID_PATHS.find((p) => url.pathname.startsWith(p));
			if (prefix) id = url.pathname.slice(prefix.length).split('/')[0];
		}
	}
	return id && ID_RE.test(id) ? id : null;
}

export const youtubeWatchUrl = (id: string) => `https://www.youtube.com/watch?v=${id}`;
export const youtubeThumbnailUrl = (id: string) => `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
/** Privacy-enhanced player (no cookies until the video is played). */
export const youtubeEmbedUrl = (id: string) => `https://www.youtube-nocookie.com/embed/${id}`;
