import { json } from '@sveltejs/kit';
import { extractAuth } from '$lib/server/request-auth';
import * as quizLogic from '$lib/server/logic/quiz';
import type { RequestHandler } from './$types';

// POST /api/quiz — create a quiz game + quiz_games + questions/options/media in one transaction
export const POST: RequestHandler = async ({ request }) => {
	let body: Record<string, unknown>;
	try {
		body = await request.json();
	} catch {
		return json({ status: 'error', error: 'คำขอไม่ถูกต้อง' }, { status: 400 });
	}

	const auth = extractAuth(request, body);
	try {
		const doc = await quizLogic.createQuiz(body, auth);
		return json({ status: 'success', doc }, { status: 201 });
	} catch (e) {
		if (e instanceof quizLogic.QuizError) {
			return json({ status: 'error', error: e.message }, { status: e.status });
		}
		console.error('[api/quiz] POST', e);
		return json({ status: 'error', error: 'เกิดข้อผิดพลาดในการสร้างเกม' }, { status: 500 });
	}
};
