import { json } from '@sveltejs/kit';
import { extractAuth } from '$lib/server/request-auth';
import * as quizLogic from '$lib/server/logic/quiz';
import type { RequestHandler } from './$types';

// GET /api/quiz/sessions/[sid]/current — current question (NO isCorrect / explanation)
export const GET: RequestHandler = async ({ params, request }) => {
	const sid = Number(params.sid);
	if (!Number.isInteger(sid) || sid <= 0) {
		return json({ status: 'error', error: 'sessionId ไม่ถูกต้อง' }, { status: 400 });
	}
	const sessionToken = request.headers.get('X-Session-Token');
	const { userId } = extractAuth(request);
	try {
		const res = await quizLogic.getCurrentQuestion(sid, sessionToken, userId);
		return json(res);
	} catch (e) {
		if (e instanceof quizLogic.QuizError) {
			return json({ status: 'error', error: e.message }, { status: e.status });
		}
		console.error('[api/quiz/sessions/:sid/current] GET', e);
		return json({ status: 'error', error: 'โหลดคำถามไม่สำเร็จ' }, { status: 500 });
	}
};
