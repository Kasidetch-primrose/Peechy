import type { MediaKind } from '$lib/data/interface/media';

// ── Save / Edit shapes (client ↔ server) ─────────────────────────────────────

export interface IQuizMediaInput {
	url?: string;
	youtubeUrl?: string;
}

export interface IQuizOptionInput {
	id?: number;
	text: string | null;
	isCorrect: boolean;
	media: IQuizMediaInput[];
}

export interface IQuizQuestionInput {
	id?: number;
	questionText: string | null;
	explanation?: string | null;
	timeLimit?: number | null;
	media: IQuizMediaInput[];
	options: IQuizOptionInput[];
}

export interface IQuizSaveInput {
	name: string;
	description?: string;
	isPublic?: boolean;
	thumbnailUrl?: string | null;
	thumbnailPositionX?: number;
	thumbnailPositionY?: number;
	defaultTimeLimit?: number | null;
	shuffleQuestions?: boolean;
	shuffleOptions?: boolean;
	showExplanation?: boolean;
	questions: IQuizQuestionInput[];
	creatorToken?: string;
}

export interface IQuizMediaItem {
	id: string; // media UUID
	kind: MediaKind;
	url: string;
	posterUrl: string | null;
	originalName: string | null;
	durationMs: number | null;
	externalId: string | null;
	sizeBytes: number | null;
}

export interface IQuizOptionEdit {
	id: number;
	text: string | null;
	isCorrect: boolean;
	orderIndex: number;
	media: IQuizMediaItem[];
}

export interface IQuizQuestionEdit {
	id: number;
	questionText: string | null;
	explanation: string | null;
	timeLimit: number | null;
	orderIndex: number;
	media: IQuizMediaItem[];
	options: IQuizOptionEdit[];
}

export interface IQuizEditDoc {
	id: number;
	name: string;
	description: string | null;
	isPublic: boolean;
	thumbnailUrl: string | null;
	thumbnailPositionX: number | null;
	thumbnailPositionY: number | null;
	creatorId: number | null;
	defaultTimeLimit: number | null;
	shuffleQuestions: boolean;
	shuffleOptions: boolean;
	showExplanation: boolean;
	questions: IQuizQuestionEdit[];
}

// ── Play / Session shapes (NEVER include isCorrect / explanation before answering!) ──

export interface IQuizPlayOption {
	id: number;
	text: string | null;
	media: IQuizMediaItem[];
}

export interface IQuizPlayQuestion {
	id: number;
	index: number;
	totalQuestions: number;
	questionText: string | null;
	timeLimit: number | null; // effective time limit in seconds (null = unlimited)
	startedAt: string; // ISO timestamp from server
	media: IQuizMediaItem[];
	options: IQuizPlayOption[];
}

export interface IQuizSessionCreated {
	sessionId: number;
	sessionToken: string;
	totalQuestions: number;
}

export interface IQuizCurrentResponse {
	status: 'success';
	finished: boolean;
	totalScore: number;
	correctCount: number;
	totalQuestions: number;
	currentIndex: number;
	question: IQuizPlayQuestion | null;
}

export interface IQuizAnswerResponse {
	status: 'success';
	isCorrect: boolean;
	timedOut: boolean;
	correctOptionId: number;
	explanation: string | null;
	score: number;
	totalScore: number;
	correctCount: number;
	finished: boolean;
	nextIndex: number;
	totalQuestions: number;
}

export interface IQuizResultItem {
	questionId: number;
	order: number;
	questionText: string | null;
	explanation: string | null;
	questionMedia: IQuizMediaItem[];
	options: Array<{
		id: number;
		text: string | null;
		isCorrect: boolean;
		media: IQuizMediaItem[];
	}>;
	selectedOptionId: number | null;
	correctOptionId: number | null;
	isCorrect: boolean;
	timedOut: boolean;
	score: number;
	timeTakenMs: number | null;
}

export interface IQuizResultResponse {
	status: 'success';
	gameId: number;
	gameName: string;
	score: number;
	maxScore: number;
	correctCount: number;
	totalQuestions: number;
	finishedAt: string;
	items: IQuizResultItem[];
}
