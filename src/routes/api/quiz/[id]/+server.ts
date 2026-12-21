import { json } from '@sveltejs/kit';
import { extractAuth } from '$lib/server/request-auth';
import { verifyGameOwnership } from '$lib/server/logic/games';
import * as quizLogic from '$lib/server/logic/quiz';
import type { RequestHandler } from './$types';

// PUT /api/quiz/[id] — save full quiz game (upsert questions/options by id, soft-delete removed)
export const PUT: RequestHandler = async ({ params, request }) => {
	const id = Number(params.id);
	if (!Number.isInteger(id) || id <= 0) {
		return json({ status: 'error', error: 'ID เกมไม่ถูกต้อง' }, { status: 400 });
	}

	let body: Record<string, unknown>;
	try {
		body = await request.json();
	} catch {
		return json({ status: 'error', error: 'คำขอไม่ถูกต้อง' }, { status: 400 });
	}

	const auth = extractAuth(request, body);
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
		const doc = await quizLogic.updateQuiz(id, body);
		return json({ status: 'success', doc });
	} catch (e) {
		if (e instanceof quizLogic.QuizError) {
			return json({ status: 'error', error: e.message }, { status: e.status });
		}
		console.error('[api/quiz/:id] PUT', e);
		return json({ status: 'error', error: 'เกิดข้อผิดพลาดในการบันทึกเกม' }, { status: 500 });
	}
};
