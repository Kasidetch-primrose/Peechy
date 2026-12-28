import { json } from '@sveltejs/kit';
import { extractAuth } from '$lib/server/request-auth';
import { verifyGameOwnership } from '$lib/server/logic/games';
import * as quizLogic from '$lib/server/logic/quiz';
import type { RequestHandler } from './$types';

// GET /api/quiz/[id]/edit — full quiz data including isCorrect (owner only; guest uses X-Creator-Token)
export const GET: RequestHandler = async ({ params, request }) => {
	const id = Number(params.id);
	if (!Number.isInteger(id) || id <= 0) {
		return json({ status: 'error', error: 'ID เกมไม่ถูกต้อง' }, { status: 400 });
	}

	const headerToken = request.headers.get('X-Creator-Token') ?? undefined;
	const auth = extractAuth(request, headerToken ? { creatorToken: headerToken } : null);

	try {
		await verifyGameOwnership(id, auth);
	} catch (e) {
		const msg = (e as Error).message;
		return json(
			{ status: 'error', error: msg === 'Game not found' ? 'ไม่พบเกมนี้' : 'ไม่มีสิทธิ์แก้ไขเกมนี้' },
			{ status: msg === 'Game not found' ? 404 : 403 }
		);
	}

	try {
		const doc = await quizLogic.getQuizForEdit(id);
		if (!doc) return json({ status: 'error', error: 'ไม่พบเกม Quiz นี้' }, { status: 404 });
		return json({ status: 'success', doc });
	} catch (e) {
		console.error('[api/quiz/:id/edit] GET', e);
		return json({ status: 'error', error: 'เกิดข้อผิดพลาดในการโหลดเกม' }, { status: 500 });
	}
};
