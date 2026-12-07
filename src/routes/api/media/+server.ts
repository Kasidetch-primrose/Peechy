import { json } from '@sveltejs/kit';
import { extractAuth } from '$lib/server/request-auth';
import * as mediaLogic from '$lib/server/logic/media';
import type { RequestHandler } from './$types';

// GET /api/media?page=1&limit=40 — the logged-in user's picture library (newest first).
// Guests have no library: their files belong to a single game (creator_token), not to a person.
export const GET: RequestHandler = async ({ request, url }) => {
	const { userId } = extractAuth(request);
	if (userId === undefined) {
		return json({ status: 'error', error: 'Unauthorized' }, { status: 401 });
	}

	const page = Number(url.searchParams.get('page')) || 1;
	const limit = Number(url.searchParams.get('limit')) || 40;

	try {
		const { docs, total, pages } = await mediaLogic.listForOwner(userId, { page, limit });
		return json({ status: 'success', docs, total, pages, page });
	} catch (e) {
		console.error('[api/media] GET', e);
		return json({ status: 'error', error: 'Internal server error' }, { status: 500 });
	}
};
