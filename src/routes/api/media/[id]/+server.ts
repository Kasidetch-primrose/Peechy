import { json } from '@sveltejs/kit';
import { extractAuth } from '$lib/server/request-auth';
import * as mediaLogic from '$lib/server/logic/media';
import type { RequestHandler } from './$types';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * DELETE /api/media/[id] — takes one item out of the logged-in user's library. The file is
 * kept, so games that already use it still show it.
 */
export const DELETE: RequestHandler = async ({ request, params }) => {
	const { userId } = extractAuth(request);
	if (userId === undefined) {
		return json({ status: 'error', error: 'Unauthorized' }, { status: 401 });
	}

	try {
		const removed = UUID.test(params.id) && (await mediaLogic.removeForOwner(userId, params.id));
		if (!removed) {
			return json({ status: 'error', error: 'ไม่พบสื่อนี้ในคลัง' }, { status: 404 });
		}
		return json({ status: 'success' });
	} catch (e) {
		console.error('[api/media] DELETE', e);
		return json({ status: 'error', error: 'Internal server error' }, { status: 500 });
	}
};
