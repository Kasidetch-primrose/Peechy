import { youtubeWatchUrl } from '$lib/utils/youtube';

export type YoutubeInfo =
	/** The video exists; embeddable = false when its owner turned embedding off (or it is private). */
	| { status: 'ok'; title: string | null; embeddable: boolean }
	/** YouTube says there is no such video. */
	| { status: 'not-found' }
	/** YouTube could not be asked (network, timeout): nothing is known. */
	| { status: 'unknown' };

/**
 * Asks YouTube's public oEmbed endpoint about a video (no API key): its title, and whether it
 * can be embedded. Best effort, 3 s timeout; never throws.
 */
export async function fetchYoutubeInfo(videoId: string): Promise<YoutubeInfo> {
	const endpoint = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(youtubeWatchUrl(videoId))}`;
	try {
		const res = await fetch(endpoint, { signal: AbortSignal.timeout(3000) });
		if (res.ok) {
			const data = (await res.json()) as { title?: unknown };
			const title = typeof data.title === 'string' ? data.title.trim().slice(0, 255) || null : null;
			return { status: 'ok', title, embeddable: true };
		}
		// 401/403: embedding disabled or private; 400/404: no such video
		if (res.status === 401 || res.status === 403)
			return { status: 'ok', title: null, embeddable: false };
		if (res.status === 400 || res.status === 404) return { status: 'not-found' };
		return { status: 'unknown' };
	} catch {
		return { status: 'unknown' };
	}
}
