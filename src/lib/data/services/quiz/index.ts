import { authFetch } from '$lib/data/stores/authUser';
import type {
	IQuizAnswerResponse,
	IQuizCurrentResponse,
	IQuizEditDoc,
	IQuizResultResponse,
	IQuizSaveInput,
	IQuizSessionCreated
} from '$lib/data/interface/quiz';

type ErrRes = { status: 'error'; error?: string };

export default class QuizService {
	static async create(
		payload: IQuizSaveInput
	): Promise<{ status: 'success'; doc: { id: number; creatorToken?: string } } | ErrRes> {
		const res = await authFetch('/api/quiz', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(payload)
		});
		return res.json();
	}

	static async getForEdit(
		id: number,
		creatorToken?: string
	): Promise<{ status: 'success'; doc: IQuizEditDoc } | ErrRes> {
		const headers: Record<string, string> = {};
		if (creatorToken) headers['X-Creator-Token'] = creatorToken;
		const res = await authFetch(`/api/quiz/${id}/edit`, { headers });
		return res.json();
	}

	static async update(
		id: number,
		payload: IQuizSaveInput
	): Promise<{ status: 'success'; doc: { id: number } } | ErrRes> {
		const res = await authFetch(`/api/quiz/${id}`, {
			method: 'PUT',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(payload)
		});
		return res.json();
	}

	static async startSession(
		gameId: number
	): Promise<({ status: 'success' } & IQuizSessionCreated) | ErrRes> {
		const res = await authFetch(`/api/quiz/${gameId}/sessions`, { method: 'POST' });
		return res.json();
	}

	static async getCurrent(
		sessionId: number,
		sessionToken: string
	): Promise<IQuizCurrentResponse | ErrRes> {
		const res = await authFetch(`/api/quiz/sessions/${sessionId}/current`, {
			headers: { 'X-Session-Token': sessionToken }
		});
		return res.json();
	}

	static async submitAnswer(
		sessionId: number,
		sessionToken: string,
		questionId: number,
		optionId: number | null
	): Promise<IQuizAnswerResponse | ErrRes> {
		const res = await authFetch(`/api/quiz/sessions/${sessionId}/answer`, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				'X-Session-Token': sessionToken
			},
			body: JSON.stringify({ questionId, optionId })
		});
		return res.json();
	}

	static async getResult(
		sessionId: number,
		sessionToken: string
	): Promise<IQuizResultResponse | ErrRes> {
		const res = await authFetch(`/api/quiz/sessions/${sessionId}/result`, {
			headers: { 'X-Session-Token': sessionToken }
		});
		return res.json();
	}
}
