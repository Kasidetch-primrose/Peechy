import { json } from '@sveltejs/kit';
import { db } from '$lib/server/db';
import { extractAuth } from '$lib/server/request-auth';
import * as mediaLogic from '$lib/server/logic/media';
import { fetchYoutubeInfo } from '$lib/server/youtube';
import { parseYoutubeId } from '$lib/utils/youtube';
import type { MediaPurpose } from '$lib/server/db/MediaModel';
import type { RequestHandler } from './$types';

const PURPOSES: readonly MediaPurpose[] = ['quiz', 'reveal'];

/**
 * POST /api/media/youtube — JSON { url, purpose? }: adds a YouTube video to the logged-in
 * user's library (or finds the one already there) and returns it as a library item, plus
 * `embeddable` (false = its owner blocks playing it on other sites; null = YouTube could not
 * be asked). Guests have no library: the quiz builder keeps their link and the server makes
 * the media row when the game is saved.
 */
export const POST: RequestHandler = async ({ request }) => {
	const { userId } = extractAuth(request);
	if (userId === undefined) {
		return json({ status: 'error', error: 'Unauthorized' }, { status: 401 });
	}

	let body: { url?: unknown; purpose?: unknown };
	try {
		body = await request.json();
	} catch {
		return json({ status: 'error', error: 'คำขอไม่ถูกต้อง' }, { status: 400 });
	}
	const videoId = typeof body.url === 'string' ? parseYoutubeId(body.url) : null;
	if (!videoId) {
		return json({ status: 'error', error: 'ลิงก์ YouTube ไม่ถูกต้อง' }, { status: 400 });
	}
	const purpose = PURPOSES.find((p) => p === body.purpose) ?? 'quiz';

	const info = await fetchYoutubeInfo(videoId);
	if (info.status === 'not-found') {
		return json({ status: 'error', error: 'ไม่พบคลิปนี้บน YouTube' }, { status: 404 });
	}

	try {
		const id = await mediaLogic.ensureYoutubeMedia(db, videoId, { ownerId: userId }, purpose, {
			title: info.status === 'ok' ? info.title : null
		});
		const doc = await mediaLogic.getForOwner(userId, id);
		if (!doc) throw new Error(`youtube media ${id} not found after ensure`);
		return json(
			{ status: 'success', doc, embeddable: info.status === 'ok' ? info.embeddable : null },
			{ status: 201 }
		);
	} catch (e) {
		console.error('[api/media/youtube] POST', e);
		return json({ status: 'error', error: 'Internal server error' }, { status: 500 });
	}
};
