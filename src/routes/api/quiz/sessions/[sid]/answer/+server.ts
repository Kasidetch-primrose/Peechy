import { json } from '@sveltejs/kit';
import { extractAuth } from '$lib/server/request-auth';
import * as quizLogic from '$lib/server/logic/quiz';
import type { RequestHandler } from './$types';

// POST /api/quiz/sessions/[sid]/answer — { questionId, optionId | null }
export const POST: RequestHandler = async ({ params, request }) => {
	const sid = Number(params.sid);
	if (!Number.isInteger(sid) || sid <= 0) {
		return json({ status: 'error', error: 'sessionId ไม่ถูกต้อง' }, { status: 400 });
	}
	let body: { questionId?: unknown; optionId?: unknown };
	try {
		body = await request.json();
	} catch {
		return json({ status: 'error', error: 'คำขอไม่ถูกต้อง' }, { status: 400 });
	}
	const sessionToken = request.headers.get('X-Session-Token');
	const { userId } = extractAuth(request);
	try {
		const res = await quizLogic.submitAnswer(sid, sessionToken, userId, body);
		return json(res);
	} catch (e) {
		if (e instanceof quizLogic.QuizError) {
			return json({ status: 'error', error: e.message }, { status: e.status });
		}
		console.error('[api/quiz/sessions/:sid/answer] POST', e);
		return json({ status: 'error', error: 'ส่งคำตอบไม่สำเร็จ' }, { status: 500 });
	}
};
