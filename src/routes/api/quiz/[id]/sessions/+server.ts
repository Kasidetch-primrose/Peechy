import { json } from '@sveltejs/kit';
import { extractAuth } from '$lib/server/request-auth';
import * as quizLogic from '$lib/server/logic/quiz';
import type { RequestHandler } from './$types';

// POST /api/quiz/[id]/sessions — start a new play session (returns sessionId + sessionToken + totalQuestions)
export const POST: RequestHandler = async ({ params, request }) => {
	const id = Number(params.id);
	if (!Number.isInteger(id) || id <= 0) {
		return json({ status: 'error', error: 'ID เกมไม่ถูกต้อง' }, { status: 400 });
	}
	const auth = extractAuth(request);
	try {
		const doc = await quizLogic.createSession(id, auth);
		return json({ status: 'success', ...doc }, { status: 201 });
	} catch (e) {
		if (e instanceof quizLogic.QuizError) {
			return json({ status: 'error', error: e.message }, { status: e.status });
		}
		console.error('[api/quiz/:id/sessions] POST', e);
		return json({ status: 'error', error: 'เริ่มเกมไม่สำเร็จ' }, { status: 500 });
	}
};
