import { writable, get } from 'svelte/store';
import QuizService from '$lib/data/services/quiz';
import { stopAllMedia } from '$lib/data/stores/nowPlaying';
import type {
	IQuizAnswerResponse,
	IQuizPlayQuestion,
	IQuizResultResponse
} from '$lib/data/interface/quiz';

export type QuizPlayPhase = 'loading' | 'playing' | 'feedback' | 'result' | 'error';

export interface QuizPlayState {
	phase: QuizPlayPhase;
	gameId: number | null;
	sessionId: number | null;
	sessionToken: string | null;
	question: IQuizPlayQuestion | null;
	selectedOptionId: number | null;
	submitting: boolean;
	feedback: IQuizAnswerResponse | null;
	result: IQuizResultResponse | null;
	totalScore: number;
	correctCount: number;
	totalQuestions: number;
	error: string;
}

function initialState(): QuizPlayState {
	return {
		phase: 'loading',
		gameId: null,
		sessionId: null,
		sessionToken: null,
		question: null,
		selectedOptionId: null,
		submitting: false,
		feedback: null,
		result: null,
		totalScore: 0,
		correctCount: 0,
		totalQuestions: 0,
		error: ''
	};
}

export const quizPlayStore = writable<QuizPlayState>(initialState());

const storageKey = (gameId: number) => `quiz_session_${gameId}`;

function readSavedSession(gameId: number): { sessionId: number; sessionToken: string } | null {
	if (typeof sessionStorage === 'undefined') return null;
	try {
		const raw = sessionStorage.getItem(storageKey(gameId));
		if (!raw) return null;
		const parsed = JSON.parse(raw);
		if (typeof parsed?.sessionId === 'number' && typeof parsed?.sessionToken === 'string') {
			return parsed;
		}
		return null;
	} catch {
		return null;
	}
}

function saveSession(gameId: number, sessionId: number, sessionToken: string) {
	if (typeof sessionStorage === 'undefined') return;
	try {
		sessionStorage.setItem(storageKey(gameId), JSON.stringify({ sessionId, sessionToken }));
	} catch {
		// ignore quota errors
	}
}

function clearSavedSession(gameId: number) {
	if (typeof sessionStorage === 'undefined') return;
	try {
		sessionStorage.removeItem(storageKey(gameId));
	} catch {
		// ignore
	}
}

export function resetQuizPlayStore() {
	stopAllMedia();
	quizPlayStore.set(initialState());
}

export async function startOrResumeQuiz(gameId: number) {
	stopAllMedia();
	quizPlayStore.set({ ...initialState(), gameId, phase: 'loading' });

	const saved = readSavedSession(gameId);
	if (saved) {
		try {
			const cur = await QuizService.getCurrent(saved.sessionId, saved.sessionToken);
			if (cur.status === 'success') {
				if (cur.finished) {
					quizPlayStore.update((s) => ({
						...s,
						sessionId: saved.sessionId,
						sessionToken: saved.sessionToken,
						totalScore: cur.totalScore,
						correctCount: cur.correctCount,
						totalQuestions: cur.totalQuestions
					}));
					await loadResult();
					return;
				}
				quizPlayStore.set({
					...initialState(),
					phase: 'playing',
					gameId,
					sessionId: saved.sessionId,
					sessionToken: saved.sessionToken,
					question: cur.question,
					totalScore: cur.totalScore,
					correctCount: cur.correctCount,
					totalQuestions: cur.totalQuestions
				});
				return;
			}
		} catch {
			// fall through to starting a new session
		}
		clearSavedSession(gameId);
	}

	await startNewSession(gameId);
}

export async function restartQuiz() {
	const gameId = get(quizPlayStore).gameId;
	if (!gameId) return;
	clearSavedSession(gameId);
	stopAllMedia();
	await startNewSession(gameId);
}

async function startNewSession(gameId: number) {
	quizPlayStore.update((s) => ({ ...s, phase: 'loading', error: '', feedback: null, result: null }));
	try {
		const started = await QuizService.startSession(gameId);
		if (started.status !== 'success') {
			quizPlayStore.update((s) => ({
				...s,
				phase: 'error',
				error: started.error ?? 'ไม่สามารถเริ่มเกม Quiz ได้'
			}));
			return;
		}
		saveSession(gameId, started.sessionId, started.sessionToken);
		quizPlayStore.update((s) => ({
			...s,
			sessionId: started.sessionId,
			sessionToken: started.sessionToken,
			totalQuestions: started.totalQuestions,
			totalScore: 0,
			correctCount: 0
		}));
		await loadCurrent();
	} catch (e) {
		quizPlayStore.update((s) => ({
			...s,
			phase: 'error',
			error: (e as Error).message || 'เกิดข้อผิดพลาดในการเริ่มเกม'
		}));
	}
}

export async function loadCurrent() {
	const { sessionId, sessionToken } = get(quizPlayStore);
	if (!sessionId || !sessionToken) return;
	stopAllMedia();
	quizPlayStore.update((s) => ({
		...s,
		phase: 'loading',
		selectedOptionId: null,
		feedback: null,
		error: ''
	}));

	try {
		const cur = await QuizService.getCurrent(sessionId, sessionToken);
		if (cur.status !== 'success') {
			quizPlayStore.update((s) => ({
				...s,
				phase: 'error',
				error: cur.error ?? 'โหลดคำถามไม่สำเร็จ'
			}));
			return;
		}
		if (cur.finished || !cur.question) {
			await loadResult();
			return;
		}
		quizPlayStore.update((s) => ({
			...s,
			phase: 'playing',
			question: cur.question,
			totalScore: cur.totalScore,
			correctCount: cur.correctCount,
			totalQuestions: cur.totalQuestions,
			selectedOptionId: null,
			feedback: null
		}));
	} catch (e) {
		quizPlayStore.update((s) => ({
			...s,
			phase: 'error',
			error: (e as Error).message || 'โหลดคำถามไม่สำเร็จ'
		}));
	}
}

export function selectOption(optionId: number) {
	quizPlayStore.update((s) => {
		if (s.phase !== 'playing' || s.submitting) return s;
		return { ...s, selectedOptionId: optionId };
	});
}

export async function submitCurrentAnswer(overrideOptionId?: number | null) {
	const s = get(quizPlayStore);
	if (s.phase !== 'playing' || s.submitting || !s.sessionId || !s.sessionToken || !s.question) {
		return;
	}
	const optionId = overrideOptionId !== undefined ? overrideOptionId : s.selectedOptionId;
	if (overrideOptionId === undefined && optionId === null) return;

	stopAllMedia();
	quizPlayStore.update((st) => ({ ...st, submitting: true, error: '' }));
	try {
		const res = await QuizService.submitAnswer(
			s.sessionId,
			s.sessionToken,
			s.question.id,
			optionId
		);
		if (res.status !== 'success') {
			quizPlayStore.update((st) => ({
				...st,
				submitting: false,
				error: res.error ?? 'ส่งคำตอบไม่สำเร็จ'
			}));
			return;
		}
		quizPlayStore.update((st) => ({
			...st,
			phase: 'feedback',
			submitting: false,
			feedback: res,
			totalScore: res.totalScore,
			correctCount: res.correctCount,
			totalQuestions: res.totalQuestions
		}));
	} catch (e) {
		quizPlayStore.update((st) => ({
			...st,
			submitting: false,
			error: (e as Error).message || 'ส่งคำตอบไม่สำเร็จ'
		}));
	}
}

export async function nextStep() {
	const s = get(quizPlayStore);
	if (s.feedback?.finished) {
		await loadResult();
	} else {
		await loadCurrent();
	}
}

export async function loadResult() {
	const { sessionId, sessionToken, gameId } = get(quizPlayStore);
	if (!sessionId || !sessionToken) return;
	stopAllMedia();
	quizPlayStore.update((s) => ({ ...s, phase: 'loading', error: '' }));
	try {
		const res = await QuizService.getResult(sessionId, sessionToken);
		if (res.status !== 'success') {
			quizPlayStore.update((s) => ({
				...s,
				phase: 'error',
				error: res.error ?? 'โหลดสรุปผลไม่สำเร็จ'
			}));
			return;
		}
		if (gameId) clearSavedSession(gameId);
		quizPlayStore.update((s) => ({
			...s,
			phase: 'result',
			result: res,
			totalScore: res.score,
			correctCount: res.correctCount,
			totalQuestions: res.totalQuestions
		}));
	} catch (e) {
		quizPlayStore.update((s) => ({
			...s,
			phase: 'error',
			error: (e as Error).message || 'โหลดสรุปผลไม่สำเร็จ'
		}));
	}
}
