import { json } from '@sveltejs/kit';
import { extractAuth } from '$lib/server/request-auth';
import * as mediaLogic from '$lib/server/logic/media';
import type { RequestHandler } from './$types';

/**
 * GET /api/media?kind=image,gif&q=cat&page=1&limit=40 — the logged-in user's media library
 * (newest first). `kind`: comma list of image | gif | audio | youtube, or `all`; default
 * image,gif (the picture library, as before). `q`: search in file names / video titles.
 * Guests have no library: their files belong to a single game (creator_token), not to a person.
 */
export const GET: RequestHandler = async ({ request, url }) => {
	const { userId } = extractAuth(request);
	if (userId === undefined) {
		return json({ status: 'error', error: 'Unauthorized' }, { status: 401 });
	}

	const page = Number(url.searchParams.get('page')) || 1;
	const limit = Number(url.searchParams.get('limit')) || 40;
	const q = url.searchParams.get('q') ?? undefined;

	const kindParam = url.searchParams.get('kind');
	let kinds: mediaLogic.LibraryKind[] | undefined;
	if (kindParam === 'all') kinds = [...mediaLogic.LIBRARY_KINDS];
	else if (kindParam) {
		const asked = kindParam.split(',').map((k) => k.trim());
		kinds = mediaLogic.LIBRARY_KINDS.filter((k) => asked.includes(k));
		if (kinds.length === 0) {
			return json({ status: 'error', error: 'ประเภทสื่อไม่ถูกต้อง' }, { status: 400 });
		}
	}

	try {
		const { docs, total, pages } = await mediaLogic.listForOwner(userId, { page, limit, kinds, q });
		return json({ status: 'success', docs, total, pages, page });
	} catch (e) {
		console.error('[api/media] GET', e);
		return json({ status: 'error', error: 'Internal server error' }, { status: 500 });
	}
};
