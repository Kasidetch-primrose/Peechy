import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { db } from '$lib/server/db';
import { games } from '$lib/server/db/GamesModel';
import { media } from '$lib/server/db/MediaModel';
import {
	quizGames,
	quizOptionMedia,
	quizOptions,
	quizQuestionMedia,
	quizQuestions,
	quizSessionAnswers,
	quizSessions
} from '$lib/server/db/QuizModel';
import { ensureMediaForUrl, ensureYoutubeMedia, type MediaOwner } from '$lib/server/logic/media';
import { keyFromPublicUrl } from '$lib/server/upload';
import { fetchYoutubeInfo } from '$lib/server/youtube';
import { parseYoutubeId } from '$lib/utils/youtube';
import { and, asc, eq, inArray, isNull, notInArray, sql } from 'drizzle-orm';
import type {
	IQuizAnswerResponse,
	IQuizCurrentResponse,
	IQuizEditDoc,
	IQuizMediaInput,
	IQuizMediaItem,
	IQuizPlayOption,
	IQuizResultItem,
	IQuizResultResponse,
	IQuizSaveInput,
	IQuizSessionCreated
} from '$lib/data/interface/quiz';

/** Error with an HTTP status code and Thai message safe to show to the user. */
export class QuizError extends Error {
	constructor(
		public status: number,
		message: string
	) {
		super(message);
	}
}

const SCORE_CORRECT = 100;
const TIMER_GRACE_MS = 2000;
const MAX_QUESTIONS = 100;
const MAX_QUESTION_TEXT = 500;
const MAX_EXPLANATION = 1000;
const MAX_OPTION_TEXT = 200;
const MAX_QUESTION_MEDIA = 1;
const MAX_OPTION_MEDIA = 1;
const MIN_OPTIONS = 2;
const MAX_OPTIONS = 6;
const MIN_TIME_LIMIT = 5;
const MAX_TIME_LIMIT = 300;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

type NormalizedMedia =
	| { kind: 'r2'; url: string }
	| { kind: 'youtube'; videoId: string; title: string | null };

interface ValidatedOption {
	id?: number;
	text: string | null;
	isCorrect: boolean;
	media: NormalizedMedia[];
}

interface ValidatedQuestion {
	id?: number;
	questionText: string | null;
	explanation: string | null;
	timeLimit: number | null;
	media: NormalizedMedia[];
	options: ValidatedOption[];
}

interface ValidatedQuiz {
	name: string;
	description: string | null;
	isPublic: boolean;
	thumbnailUrl: string | null;
	thumbnailPositionX: number;
	thumbnailPositionY: number;
	defaultTimeLimit: number | null;
	shuffleQuestions: boolean;
	shuffleOptions: boolean;
	showExplanation: boolean;
	questions: ValidatedQuestion[];
}

function cleanText(v: unknown): string | null {
	if (typeof v !== 'string') return null;
	const t = v.trim();
	return t.length ? t : null;
}

function validateTimeLimit(v: unknown, label: string): number | null {
	if (v === null || v === undefined || v === '') return null;
	const n = Number(v);
	if (!Number.isInteger(n) || n < MIN_TIME_LIMIT || n > MAX_TIME_LIMIT) {
		throw new QuizError(400, `${label}ต้องเป็นตัวเลข ${MIN_TIME_LIMIT}–${MAX_TIME_LIMIT} วินาที หรือไม่จำกัด`);
	}
	return n;
}

function validateMediaList(raw: unknown, max: number, label: string): NormalizedMedia[] {
	if (!Array.isArray(raw)) return [];
	if (raw.length > max) {
		throw new QuizError(400, `${label}ใส่สื่อได้ไม่เกิน ${max} รายการ`);
	}
	const out: NormalizedMedia[] = [];
	for (const entry of raw) {
		const m = (entry ?? {}) as IQuizMediaInput;
		const hasUrl = typeof m.url === 'string' && m.url.trim().length > 0;
		const hasYt = typeof m.youtubeUrl === 'string' && m.youtubeUrl.trim().length > 0;
		if (hasUrl === hasYt) {
			throw new QuizError(400, `${label}: ข้อมูลสื่อไม่ถูกต้อง`);
		}
		if (hasUrl) {
			const url = m.url!.trim();
			if (keyFromPublicUrl(url) === null) {
				throw new QuizError(400, `${label}: อนุญาตเฉพาะไฟล์ที่อัปโหลดบน Peechy เท่านั้น`);
			}
			out.push({ kind: 'r2', url });
		} else {
			const videoId = parseYoutubeId(m.youtubeUrl!);
			if (!videoId) {
				throw new QuizError(400, `${label}: ลิงก์ YouTube ไม่ถูกต้อง`);
			}
			out.push({ kind: 'youtube', videoId, title: null });
		}
	}
	return out;
}

export function validateQuizInput(raw: unknown): ValidatedQuiz {
	if (!raw || typeof raw !== 'object') {
		throw new QuizError(400, 'ข้อมูลเกมไม่ถูกต้อง');
	}
	const input = raw as IQuizSaveInput;
	const name = cleanText(input.name);
	if (!name) throw new QuizError(400, 'กรุณาใส่ชื่อเกม');
	if (name.length > 255) throw new QuizError(400, 'ชื่อเกมต้องไม่เกิน 255 ตัวอักษร');

	const description = cleanText(input.description);
	const thumbnailUrl = cleanText(input.thumbnailUrl);
	if (thumbnailUrl && !isValidHttpUrl(thumbnailUrl)) {
		throw new QuizError(400, 'URL ภาพปกไม่ถูกต้อง');
	}
	const posX =
		typeof input.thumbnailPositionX === 'number' && Number.isFinite(input.thumbnailPositionX)
			? Math.min(100, Math.max(0, input.thumbnailPositionX))
			: 50;
	const posY =
		typeof input.thumbnailPositionY === 'number' && Number.isFinite(input.thumbnailPositionY)
			? Math.min(100, Math.max(0, input.thumbnailPositionY))
			: 50;

	const defaultTimeLimit = validateTimeLimit(input.defaultTimeLimit, 'เวลาเริ่มต้น');

	if (!Array.isArray(input.questions) || input.questions.length < 1) {
		throw new QuizError(400, 'ต้องมีคำถามอย่างน้อย 1 ข้อ');
	}
	if (input.questions.length > MAX_QUESTIONS) {
		throw new QuizError(400, `มีคำถามได้ไม่เกิน ${MAX_QUESTIONS} ข้อ`);
	}

	const questions: ValidatedQuestion[] = input.questions.map((q, qi) => {
		const qLabel = `ข้อที่ ${qi + 1}`;
		if (!q || typeof q !== 'object') throw new QuizError(400, `${qLabel}: ข้อมูลไม่ถูกต้อง`);

		const questionText = cleanText(q.questionText);
		if (questionText && questionText.length > MAX_QUESTION_TEXT) {
			throw new QuizError(400, `${qLabel}: ข้อความคำถามต้องไม่เกิน ${MAX_QUESTION_TEXT} ตัวอักษร`);
		}
		const explanation = cleanText(q.explanation);
		if (explanation && explanation.length > MAX_EXPLANATION) {
			throw new QuizError(400, `${qLabel}: คำอธิบายเฉลยต้องไม่เกิน ${MAX_EXPLANATION} ตัวอักษร`);
		}
		const timeLimit = validateTimeLimit(q.timeLimit, `${qLabel} เวลาจำกัด`);
		const qMedia = validateMediaList(q.media, MAX_QUESTION_MEDIA, qLabel);
		if (!questionText && qMedia.length === 0) {
			throw new QuizError(400, `${qLabel}: ต้องมีข้อความคำถามหรือสื่ออย่างน้อย 1 อย่าง`);
		}

		if (!Array.isArray(q.options) || q.options.length < MIN_OPTIONS || q.options.length > MAX_OPTIONS) {
			throw new QuizError(400, `${qLabel}: ต้องมีตัวเลือก ${MIN_OPTIONS}–${MAX_OPTIONS} ข้อ`);
		}

		let correctCount = 0;
		const options: ValidatedOption[] = q.options.map((o, oi) => {
			const oLabel = `${qLabel} ตัวเลือกที่ ${oi + 1}`;
			if (!o || typeof o !== 'object') throw new QuizError(400, `${oLabel}: ข้อมูลไม่ถูกต้อง`);
			const text = cleanText(o.text);
			if (text && text.length > MAX_OPTION_TEXT) {
				throw new QuizError(400, `${oLabel}: ข้อความตัวเลือกต้องไม่เกิน ${MAX_OPTION_TEXT} ตัวอักษร`);
			}
			const oMedia = validateMediaList(o.media, MAX_OPTION_MEDIA, oLabel);
			if (!text && oMedia.length === 0) {
				throw new QuizError(400, `${oLabel}: ต้องมีข้อความหรือสื่ออย่างน้อย 1 อย่าง`);
			}
			const isCorrect = Boolean(o.isCorrect);
			if (isCorrect) correctCount++;
			const id = typeof o.id === 'number' && Number.isInteger(o.id) && o.id > 0 ? o.id : undefined;
			return { id, text, isCorrect, media: oMedia };
		});

		if (correctCount !== 1) {
			throw new QuizError(400, `${qLabel}: ต้องเลือกคำตอบที่ถูกต้องพอดี 1 ข้อ`);
		}

		const id = typeof q.id === 'number' && Number.isInteger(q.id) && q.id > 0 ? q.id : undefined;
		return { id, questionText, explanation, timeLimit, media: qMedia, options };
	});

	return {
		name,
		description,
		isPublic: input.isPublic !== undefined ? Boolean(input.isPublic) : true,
		thumbnailUrl,
		thumbnailPositionX: posX,
		thumbnailPositionY: posY,
		defaultTimeLimit,
		shuffleQuestions: Boolean(input.shuffleQuestions),
		shuffleOptions: Boolean(input.shuffleOptions),
		showExplanation: input.showExplanation !== undefined ? Boolean(input.showExplanation) : true,
		questions
	};
}

function isValidHttpUrl(url: string): boolean {
	try {
		const p = new URL(url);
		return p.protocol === 'https:' || p.protocol === 'http:';
	} catch {
		return false;
	}
}

/** Pre-fetch YouTube titles outside the DB transaction (best-effort, 3s timeout each). */
async function prefetchYoutubeTitles(quiz: ValidatedQuiz): Promise<void> {
	const ids = new Set<string>();
	for (const q of quiz.questions) {
		for (const m of q.media) if (m.kind === 'youtube') ids.add(m.videoId);
		for (const o of q.options) {
			for (const m of o.media) if (m.kind === 'youtube') ids.add(m.videoId);
		}
	}
	if (ids.size === 0) return;
	const titles = new Map<string, string | null>();
	await Promise.all(
		[...ids].map(async (videoId) => {
			try {
				const info = await fetchYoutubeInfo(videoId);
				titles.set(videoId, info.status === 'ok' ? info.title : null);
			} catch {
				titles.set(videoId, null);
			}
		})
	);
	for (const q of quiz.questions) {
		for (const m of q.media) if (m.kind === 'youtube') m.title = titles.get(m.videoId) ?? null;
		for (const o of q.options) {
			for (const m of o.media) if (m.kind === 'youtube') m.title = titles.get(m.videoId) ?? null;
		}
	}
}

async function resolveMediaId(tx: Tx, m: NormalizedMedia, owner: MediaOwner): Promise<string> {
	if (m.kind === 'youtube') {
		return ensureYoutubeMedia(tx, m.videoId, owner, 'quiz', { title: m.title });
	}
	const id = await ensureMediaForUrl(tx, m.url, owner, 'quiz');
	if (!id) throw new QuizError(400, 'ไม่สามารถเชื่อมโยงไฟล์สื่อได้');
	return id;
}

const mediaSelectFields = {
	id: media.id,
	kind: media.kind,
	url: media.url,
	posterUrl: media.posterUrl,
	originalName: media.originalName,
	durationMs: media.durationMs,
	externalId: media.externalId,
	sizeBytes: media.sizeBytes
};

async function loadMediaForQuestions(questionIds: number[]) {
	const byQuestion = new Map<number, IQuizMediaItem[]>();
	if (questionIds.length === 0) return byQuestion;
	const rows = await db
		.select({
			questionId: quizQuestionMedia.questionId,
			orderIndex: quizQuestionMedia.orderIndex,
			...mediaSelectFields
		})
		.from(quizQuestionMedia)
		.innerJoin(media, eq(media.id, quizQuestionMedia.mediaId))
		.where(and(inArray(quizQuestionMedia.questionId, questionIds), isNull(quizQuestionMedia.deletedAt)))
		.orderBy(asc(quizQuestionMedia.orderIndex), asc(quizQuestionMedia.id));
	for (const r of rows) {
		const list = byQuestion.get(r.questionId) ?? [];
		list.push({
			id: r.id,
			kind: r.kind,
			url: r.url,
			posterUrl: r.posterUrl,
			originalName: r.originalName,
			durationMs: r.durationMs,
			externalId: r.externalId,
			sizeBytes: r.sizeBytes
		});
		byQuestion.set(r.questionId, list);
	}
	return byQuestion;
}

async function loadMediaForOptions(optionIds: number[]) {
	const byOption = new Map<number, IQuizMediaItem[]>();
	if (optionIds.length === 0) return byOption;
	const rows = await db
		.select({
			optionId: quizOptionMedia.optionId,
			orderIndex: quizOptionMedia.orderIndex,
			...mediaSelectFields
		})
		.from(quizOptionMedia)
		.innerJoin(media, eq(media.id, quizOptionMedia.mediaId))
		.where(and(inArray(quizOptionMedia.optionId, optionIds), isNull(quizOptionMedia.deletedAt)))
		.orderBy(asc(quizOptionMedia.orderIndex), asc(quizOptionMedia.id));
	for (const r of rows) {
		const list = byOption.get(r.optionId) ?? [];
		list.push({
			id: r.id,
			kind: r.kind,
			url: r.url,
			posterUrl: r.posterUrl,
			originalName: r.originalName,
			durationMs: r.durationMs,
			externalId: r.externalId,
			sizeBytes: r.sizeBytes
		});
		byOption.set(r.optionId, list);
	}
	return byOption;
}

async function replaceQuestionMedia(tx: Tx, questionId: number, items: NormalizedMedia[], owner: MediaOwner) {
	await tx
		.update(quizQuestionMedia)
		.set({ deletedAt: new Date() })
		.where(and(eq(quizQuestionMedia.questionId, questionId), isNull(quizQuestionMedia.deletedAt)));
	for (let i = 0; i < items.length; i++) {
		const mediaId = await resolveMediaId(tx, items[i], owner);
		await tx.insert(quizQuestionMedia).values({ questionId, mediaId, orderIndex: i });
	}
}

async function replaceOptionMedia(tx: Tx, optionId: number, items: NormalizedMedia[], owner: MediaOwner) {
	await tx
		.update(quizOptionMedia)
		.set({ deletedAt: new Date() })
		.where(and(eq(quizOptionMedia.optionId, optionId), isNull(quizOptionMedia.deletedAt)));
	for (let i = 0; i < items.length; i++) {
		const mediaId = await resolveMediaId(tx, items[i], owner);
		await tx.insert(quizOptionMedia).values({ optionId, mediaId, orderIndex: i });
	}
}

// ── Create / Edit ────────────────────────────────────────────────────────────

export async function createQuiz(
	raw: unknown,
	auth: { userId?: number }
): Promise<{ id: number; creatorToken?: string }> {
	const data = validateQuizInput(raw);
	await prefetchYoutubeTitles(data);

	const creatorId = auth.userId ?? null;
	const creatorToken = creatorId === null ? randomBytes(24).toString('hex') : undefined;
	const owner: MediaOwner = { ownerId: creatorId, ownerToken: creatorToken ?? null };

	const gameId = await db.transaction(async (tx) => {
		const thumbnailMediaId = data.thumbnailUrl
			? await ensureMediaForUrl(tx, data.thumbnailUrl, owner, 'game-thumbnail')
			: null;

		const [created] = await tx
			.insert(games)
			.values({
				type: 'quiz',
				name: data.name,
				description: data.description,
				creatorId,
				creatorToken: creatorToken ?? null,
				isPublic: data.isPublic,
				thumbnailUrl: data.thumbnailUrl,
				thumbnailMediaId,
				thumbnailPositionX: data.thumbnailPositionX,
				thumbnailPositionY: data.thumbnailPositionY
			})
			.returning({ id: games.id });

		await tx.insert(quizGames).values({
			gameId: created.id,
			gameType: 'quiz',
			defaultTimeLimit: data.defaultTimeLimit,
			shuffleQuestions: data.shuffleQuestions,
			shuffleOptions: data.shuffleOptions,
			showExplanation: data.showExplanation
		});

		for (let qi = 0; qi < data.questions.length; qi++) {
			const q = data.questions[qi];
			const [qRow] = await tx
				.insert(quizQuestions)
				.values({
					gameId: created.id,
					questionText: q.questionText,
					explanation: q.explanation,
					timeLimit: q.timeLimit,
					orderIndex: qi
				})
				.returning({ id: quizQuestions.id });

			await replaceQuestionMedia(tx, qRow.id, q.media, owner);

			for (let oi = 0; oi < q.options.length; oi++) {
				const o = q.options[oi];
				const [oRow] = await tx
					.insert(quizOptions)
					.values({
						questionId: qRow.id,
						optionText: o.text,
						isCorrect: o.isCorrect,
						orderIndex: oi
					})
					.returning({ id: quizOptions.id });

				await replaceOptionMedia(tx, oRow.id, o.media, owner);
			}
		}

		return created.id;
	});

	return creatorToken ? { id: gameId, creatorToken } : { id: gameId };
}

export async function getQuizForEdit(gameId: number): Promise<IQuizEditDoc | null> {
	const [row] = await db
		.select({
			id: games.id,
			type: games.type,
			name: games.name,
			description: games.description,
			isPublic: games.isPublic,
			thumbnailUrl: games.thumbnailUrl,
			thumbnailPositionX: games.thumbnailPositionX,
			thumbnailPositionY: games.thumbnailPositionY,
			creatorId: games.creatorId,
			defaultTimeLimit: quizGames.defaultTimeLimit,
			shuffleQuestions: quizGames.shuffleQuestions,
			shuffleOptions: quizGames.shuffleOptions,
			showExplanation: quizGames.showExplanation
		})
		.from(games)
		.innerJoin(quizGames, eq(quizGames.gameId, games.id))
		.where(and(eq(games.id, gameId), eq(games.type, 'quiz'), isNull(games.deletedAt)));

	if (!row) return null;

	const qRows = await db
		.select({
			id: quizQuestions.id,
			questionText: quizQuestions.questionText,
			explanation: quizQuestions.explanation,
			timeLimit: quizQuestions.timeLimit,
			orderIndex: quizQuestions.orderIndex
		})
		.from(quizQuestions)
		.where(and(eq(quizQuestions.gameId, gameId), isNull(quizQuestions.deletedAt)))
		.orderBy(asc(quizQuestions.orderIndex), asc(quizQuestions.id));

	const qIds = qRows.map((q) => q.id);
	const [qMediaMap, oRows] = await Promise.all([
		loadMediaForQuestions(qIds),
		qIds.length
			? db
					.select({
						id: quizOptions.id,
						questionId: quizOptions.questionId,
						optionText: quizOptions.optionText,
						isCorrect: quizOptions.isCorrect,
						orderIndex: quizOptions.orderIndex
					})
					.from(quizOptions)
					.where(and(inArray(quizOptions.questionId, qIds), isNull(quizOptions.deletedAt)))
					.orderBy(asc(quizOptions.orderIndex), asc(quizOptions.id))
			: Promise.resolve([])
	]);

	const oMediaMap = await loadMediaForOptions(oRows.map((o) => o.id));
	const optionsByQ = new Map<number, typeof oRows>();
	for (const o of oRows) {
		const list = optionsByQ.get(o.questionId) ?? [];
		list.push(o);
		optionsByQ.set(o.questionId, list);
	}

	return {
		id: row.id,
		name: row.name,
		description: row.description,
		isPublic: row.isPublic ?? true,
		thumbnailUrl: row.thumbnailUrl,
		thumbnailPositionX: row.thumbnailPositionX,
		thumbnailPositionY: row.thumbnailPositionY,
		creatorId: row.creatorId,
		defaultTimeLimit: row.defaultTimeLimit,
		shuffleQuestions: row.shuffleQuestions,
		shuffleOptions: row.shuffleOptions,
		showExplanation: row.showExplanation,
		questions: qRows.map((q) => ({
			id: q.id,
			questionText: q.questionText,
			explanation: q.explanation,
			timeLimit: q.timeLimit,
			orderIndex: q.orderIndex,
			media: qMediaMap.get(q.id) ?? [],
			options: (optionsByQ.get(q.id) ?? []).map((o) => ({
				id: o.id,
				text: o.optionText,
				isCorrect: o.isCorrect,
				orderIndex: o.orderIndex,
				media: oMediaMap.get(o.id) ?? []
			}))
		}))
	};
}

export async function updateQuiz(gameId: number, raw: unknown): Promise<{ id: number }> {
	const data = validateQuizInput(raw);
	await prefetchYoutubeTitles(data);

	await db.transaction(async (tx) => {
		const [current] = await tx
			.select({
				id: games.id,
				type: games.type,
				creatorId: games.creatorId,
				creatorToken: games.creatorToken
			})
			.from(games)
			.where(and(eq(games.id, gameId), isNull(games.deletedAt)));
		if (!current || current.type !== 'quiz') {
			throw new QuizError(404, 'ไม่พบเกม Quiz นี้');
		}

		const owner: MediaOwner = { ownerId: current.creatorId, ownerToken: current.creatorToken };
		const thumbnailMediaId = data.thumbnailUrl
			? await ensureMediaForUrl(tx, data.thumbnailUrl, owner, 'game-thumbnail')
			: null;

		await tx
			.update(games)
			.set({
				name: data.name,
				description: data.description,
				isPublic: data.isPublic,
				thumbnailUrl: data.thumbnailUrl,
				thumbnailMediaId,
				thumbnailPositionX: data.thumbnailPositionX,
				thumbnailPositionY: data.thumbnailPositionY
			})
			.where(eq(games.id, gameId));

		await tx
			.insert(quizGames)
			.values({
				gameId,
				gameType: 'quiz',
				defaultTimeLimit: data.defaultTimeLimit,
				shuffleQuestions: data.shuffleQuestions,
				shuffleOptions: data.shuffleOptions,
				showExplanation: data.showExplanation
			})
			.onConflictDoUpdate({
				target: quizGames.gameId,
				set: {
					defaultTimeLimit: data.defaultTimeLimit,
					shuffleQuestions: data.shuffleQuestions,
					shuffleOptions: data.shuffleOptions,
					showExplanation: data.showExplanation
				}
			});

		const existingQuestions = await tx
			.select({ id: quizQuestions.id })
			.from(quizQuestions)
			.where(and(eq(quizQuestions.gameId, gameId), isNull(quizQuestions.deletedAt)));
		const validQIds = new Set(existingQuestions.map((q) => q.id));
		const keptQIds: number[] = [];

		for (let qi = 0; qi < data.questions.length; qi++) {
			const q = data.questions[qi];
			let questionId: number;
			if (q.id && validQIds.has(q.id)) {
				questionId = q.id;
				await tx
					.update(quizQuestions)
					.set({
						questionText: q.questionText,
						explanation: q.explanation,
						timeLimit: q.timeLimit,
						orderIndex: qi
					})
					.where(eq(quizQuestions.id, questionId));
			} else {
				const [inserted] = await tx
					.insert(quizQuestions)
					.values({
						gameId,
						questionText: q.questionText,
						explanation: q.explanation,
						timeLimit: q.timeLimit,
						orderIndex: qi
					})
					.returning({ id: quizQuestions.id });
				questionId = inserted.id;
			}
			keptQIds.push(questionId);

			await replaceQuestionMedia(tx, questionId, q.media, owner);

			const existingOptions = await tx
				.select({ id: quizOptions.id })
				.from(quizOptions)
				.where(and(eq(quizOptions.questionId, questionId), isNull(quizOptions.deletedAt)));
			const validOIds = new Set(existingOptions.map((o) => o.id));

			// Clear is_correct on all existing options first so switching the correct answer
			// never trips quiz_options_one_correct_uq during upsert.
			if (validOIds.size > 0) {
				await tx
					.update(quizOptions)
					.set({ isCorrect: false })
					.where(and(eq(quizOptions.questionId, questionId), isNull(quizOptions.deletedAt)));
			}

			const keptOIds: number[] = [];
			for (let oi = 0; oi < q.options.length; oi++) {
				const o = q.options[oi];
				let optionId: number;
				if (o.id && validOIds.has(o.id)) {
					optionId = o.id;
					await tx
						.update(quizOptions)
						.set({
							optionText: o.text,
							isCorrect: o.isCorrect,
							orderIndex: oi
						})
						.where(eq(quizOptions.id, optionId));
				} else {
					const [inserted] = await tx
						.insert(quizOptions)
						.values({
							questionId,
							optionText: o.text,
							isCorrect: o.isCorrect,
							orderIndex: oi
						})
						.returning({ id: quizOptions.id });
					optionId = inserted.id;
				}
				keptOIds.push(optionId);
				await replaceOptionMedia(tx, optionId, o.media, owner);
			}

			// Soft-delete options removed from this question
			if (keptOIds.length > 0) {
				await tx
					.update(quizOptions)
					.set({ deletedAt: new Date(), isCorrect: false })
					.where(
						and(
							eq(quizOptions.questionId, questionId),
							isNull(quizOptions.deletedAt),
							notInArray(quizOptions.id, keptOIds)
						)
					);
			}
		}

		// Soft-delete questions removed from this game
		if (keptQIds.length > 0) {
			await tx
				.update(quizQuestions)
				.set({ deletedAt: new Date() })
				.where(
					and(
						eq(quizQuestions.gameId, gameId),
						isNull(quizQuestions.deletedAt),
						notInArray(quizQuestions.id, keptQIds)
					)
				);
		}
	});

	return { id: gameId };
}

// ── Play / Sessions ──────────────────────────────────────────────────────────

function hashToken(token: string): string {
	return createHash('sha256').update(token).digest('hex');
}

function tokensMatch(sent: string, storedHash: string): boolean {
	const a = Buffer.from(hashToken(sent), 'hex');
	const b = Buffer.from(storedHash.trim(), 'hex');
	return a.length === b.length && timingSafeEqual(a, b);
}

function shuffleInPlace<T>(arr: T[]): T[] {
	for (let i = arr.length - 1; i > 0; i--) {
		const j = Math.floor(Math.random() * (i + 1));
		[arr[i], arr[j]] = [arr[j], arr[i]];
	}
	return arr;
}

/** Deterministic option shuffle per (sessionId, questionId) so refresh keeps order stable. */
function seededShuffle<T>(arr: T[], seedStr: string): T[] {
	const digest = createHash('sha256').update(seedStr).digest();
	const out = [...arr];
	for (let i = out.length - 1; i > 0; i--) {
		const byte = digest[i % digest.length] ?? 0;
		const j = byte % (i + 1);
		[out[i], out[j]] = [out[j], out[i]];
	}
	return out;
}

async function verifySessionAccess(
	sessionId: number,
	sessionToken: string | null,
	userId: number | undefined
) {
	if (!sessionToken) throw new QuizError(401, 'ไม่พบ token ของ session');
	const [session] = await db
		.select()
		.from(quizSessions)
		.where(and(eq(quizSessions.id, sessionId), isNull(quizSessions.deletedAt)));
	if (!session) throw new QuizError(404, 'ไม่พบ session การเล่นนี้');
	if (!tokensMatch(sessionToken, session.tokenHash)) {
		throw new QuizError(403, 'ไม่มีสิทธิ์เข้าถึง session นี้');
	}
	if (session.userId !== null && session.userId !== userId) {
		throw new QuizError(403, 'session นี้เป็นของผู้ใช้อื่น');
	}
	return session;
}

export async function createSession(
	gameId: number,
	auth: { userId?: number }
): Promise<IQuizSessionCreated> {
	const [game] = await db
		.select({
			id: games.id,
			type: games.type,
			shuffleQuestions: quizGames.shuffleQuestions
		})
		.from(games)
		.innerJoin(quizGames, eq(quizGames.gameId, games.id))
		.where(and(eq(games.id, gameId), eq(games.type, 'quiz'), isNull(games.deletedAt)));

	if (!game) throw new QuizError(404, 'ไม่พบเกม Quiz นี้');

	const qRows = await db
		.select({ id: quizQuestions.id })
		.from(quizQuestions)
		.where(and(eq(quizQuestions.gameId, gameId), isNull(quizQuestions.deletedAt)))
		.orderBy(asc(quizQuestions.orderIndex), asc(quizQuestions.id));

	if (qRows.length === 0) throw new QuizError(400, 'เกมนี้ยังไม่มีคำถาม');

	const questionOrder = qRows.map((q) => q.id);
	if (game.shuffleQuestions) shuffleInPlace(questionOrder);

	const sessionToken = randomBytes(32).toString('hex');
	const tokenHash = hashToken(sessionToken);

	const [created] = await db.transaction(async (tx) => {
		await tx
			.update(games)
			.set({ playCount: sql`coalesce(${games.playCount}, 0) + 1` })
			.where(eq(games.id, gameId));

		return tx
			.insert(quizSessions)
			.values({
				gameId,
				userId: auth.userId ?? null,
				tokenHash,
				questionOrder,
				currentIndex: 0,
				currentQuestionStartedAt: null,
				score: 0,
				correctCount: 0,
				totalQuestions: questionOrder.length,
				finishedAt: null
			})
			.returning({ id: quizSessions.id });
	});

	return {
		sessionId: created.id,
		sessionToken,
		totalQuestions: questionOrder.length
	};
}

/**
 * Returns the current question for the player WITHOUT isCorrect or explanation (rule 9).
 * Sets current_question_started_at only if it is null (refreshing never resets the timer).
 */
export async function getCurrentQuestion(
	sessionId: number,
	sessionToken: string | null,
	userId: number | undefined
): Promise<IQuizCurrentResponse> {
	const session = await verifySessionAccess(sessionId, sessionToken, userId);

	if (session.finishedAt || session.currentIndex >= session.questionOrder.length) {
		return {
			status: 'success',
			finished: true,
			totalScore: session.score,
			correctCount: session.correctCount,
			totalQuestions: session.totalQuestions,
			currentIndex: session.currentIndex,
			question: null
		};
	}

	const questionId = session.questionOrder[session.currentIndex];
	const [quizCfg] = await db
		.select({
			defaultTimeLimit: quizGames.defaultTimeLimit,
			shuffleOptions: quizGames.shuffleOptions
		})
		.from(quizGames)
		.where(eq(quizGames.gameId, session.gameId));

	// Player-safe select: NO isCorrect, NO explanation!
	const [qRow] = await db
		.select({
			id: quizQuestions.id,
			questionText: quizQuestions.questionText,
			timeLimit: quizQuestions.timeLimit
		})
		.from(quizQuestions)
		.where(and(eq(quizQuestions.id, questionId), isNull(quizQuestions.deletedAt)));

	if (!qRow) throw new QuizError(404, 'ไม่พบคำถามข้อนี้ (อาจถูกลบไปแล้ว)');

	// Set startedAt only once per question atomically
	let startedAt = session.currentQuestionStartedAt;
	if (!startedAt) {
		const now = new Date();
		const [updated] = await db
			.update(quizSessions)
			.set({ currentQuestionStartedAt: now })
			.where(and(eq(quizSessions.id, sessionId), isNull(quizSessions.currentQuestionStartedAt)))
			.returning({ currentQuestionStartedAt: quizSessions.currentQuestionStartedAt });
		if (updated?.currentQuestionStartedAt) {
			startedAt = updated.currentQuestionStartedAt;
		} else {
			const [fresh] = await db
				.select({ currentQuestionStartedAt: quizSessions.currentQuestionStartedAt })
				.from(quizSessions)
				.where(eq(quizSessions.id, sessionId));
			startedAt = fresh?.currentQuestionStartedAt ?? now;
		}
	}

	// Player-safe select: NO isCorrect!
	const oRows = await db
		.select({
			id: quizOptions.id,
			optionText: quizOptions.optionText,
			orderIndex: quizOptions.orderIndex
		})
		.from(quizOptions)
		.where(and(eq(quizOptions.questionId, qRow.id), isNull(quizOptions.deletedAt)))
		.orderBy(asc(quizOptions.orderIndex), asc(quizOptions.id));

	const [qMediaMap, oMediaMap] = await Promise.all([
		loadMediaForQuestions([qRow.id]),
		loadMediaForOptions(oRows.map((o) => o.id))
	]);

	let options: IQuizPlayOption[] = oRows.map((o) => ({
		id: o.id,
		text: o.optionText,
		media: oMediaMap.get(o.id) ?? []
	}));
	if (quizCfg?.shuffleOptions) {
		options = seededShuffle(options, `${session.id}:${qRow.id}`);
	}

	return {
		status: 'success',
		finished: false,
		totalScore: session.score,
		correctCount: session.correctCount,
		totalQuestions: session.totalQuestions,
		currentIndex: session.currentIndex,
		question: {
			id: qRow.id,
			index: session.currentIndex,
			totalQuestions: session.totalQuestions,
			questionText: qRow.questionText,
			timeLimit: qRow.timeLimit ?? quizCfg?.defaultTimeLimit ?? null,
			startedAt: startedAt.toISOString(),
			media: qMediaMap.get(qRow.id) ?? [],
			options
		}
	};
}

export async function submitAnswer(
	sessionId: number,
	sessionToken: string | null,
	userId: number | undefined,
	body: { questionId?: unknown; optionId?: unknown }
): Promise<IQuizAnswerResponse> {
	if (!sessionToken) throw new QuizError(401, 'ไม่พบ token ของ session');

	const questionId = Number(body.questionId);
	if (!Number.isInteger(questionId) || questionId <= 0) {
		throw new QuizError(400, 'questionId ไม่ถูกต้อง');
	}
	const optionIdRaw = body.optionId;
	const optionId =
		optionIdRaw === null || optionIdRaw === undefined ? null : Number(optionIdRaw);
	if (optionId !== null && (!Number.isInteger(optionId) || optionId <= 0)) {
		throw new QuizError(400, 'optionId ไม่ถูกต้อง');
	}

	return db.transaction(async (tx) => {
		// Lock session row to prevent double-submit / race conditions
		const [session] = await tx
			.select()
			.from(quizSessions)
			.where(and(eq(quizSessions.id, sessionId), isNull(quizSessions.deletedAt)))
			.for('update');

		if (!session) throw new QuizError(404, 'ไม่พบ session การเล่นนี้');
		if (!tokensMatch(sessionToken, session.tokenHash)) {
			throw new QuizError(403, 'ไม่มีสิทธิ์เข้าถึง session นี้');
		}
		if (session.userId !== null && session.userId !== userId) {
			throw new QuizError(403, 'session นี้เป็นของผู้ใช้อื่น');
		}
		if (session.finishedAt) throw new QuizError(409, 'เกมนี้จบไปแล้ว');

		const expectedQuestionId = session.questionOrder[session.currentIndex];
		if (expectedQuestionId !== questionId) {
			throw new QuizError(409, 'ไม่ใช่คำถามข้อปัจจุบัน');
		}

		// Double-submit guard (also backed by UNIQUE (session_id, question_id))
		const [already] = await tx
			.select({ id: quizSessionAnswers.id })
			.from(quizSessionAnswers)
			.where(
				and(
					eq(quizSessionAnswers.sessionId, sessionId),
					eq(quizSessionAnswers.questionId, questionId)
				)
			)
			.limit(1);
		if (already) throw new QuizError(409, 'ตอบข้อนี้ไปแล้ว');

		const [quizCfg] = await tx
			.select({
				defaultTimeLimit: quizGames.defaultTimeLimit,
				showExplanation: quizGames.showExplanation
			})
			.from(quizGames)
			.where(eq(quizGames.gameId, session.gameId));

		const [qRow] = await tx
			.select({
				id: quizQuestions.id,
				explanation: quizQuestions.explanation,
				timeLimit: quizQuestions.timeLimit
			})
			.from(quizQuestions)
			.where(and(eq(quizQuestions.id, questionId), isNull(quizQuestions.deletedAt)));
		if (!qRow) throw new QuizError(404, 'ไม่พบคำถามข้อนี้');

		const options = await tx
			.select({ id: quizOptions.id, isCorrect: quizOptions.isCorrect })
			.from(quizOptions)
			.where(and(eq(quizOptions.questionId, questionId), isNull(quizOptions.deletedAt)));

		const correctOption = options.find((o) => o.isCorrect);
		if (!correctOption) throw new QuizError(500, 'คำถามนี้ไม่มีคำตอบที่ถูกต้อง');

		if (optionId !== null && !options.some((o) => o.id === optionId)) {
			throw new QuizError(400, 'ตัวเลือกไม่ถูกต้อง');
		}

		const now = new Date();
		const startedAt = session.currentQuestionStartedAt ?? now;
		const timeTakenMs = Math.max(0, now.getTime() - startedAt.getTime());
		const effectiveTimeLimit = qRow.timeLimit ?? quizCfg?.defaultTimeLimit ?? null;
		const overTime =
			effectiveTimeLimit !== null && timeTakenMs > effectiveTimeLimit * 1000 + TIMER_GRACE_MS;

		const timedOut = optionId === null || overTime;
		const selectedOptionId = timedOut ? null : optionId;
		const isCorrect = !timedOut && selectedOptionId === correctOption.id;
		const points = isCorrect ? SCORE_CORRECT : 0;

		await tx.insert(quizSessionAnswers).values({
			sessionId,
			questionId,
			selectedOptionId,
			isCorrect,
			score: points,
			timeTakenMs,
			answeredAt: now
		});

		const nextIndex = session.currentIndex + 1;
		const finished = nextIndex >= session.questionOrder.length;
		const totalScore = session.score + points;
		const correctCount = session.correctCount + (isCorrect ? 1 : 0);

		await tx
			.update(quizSessions)
			.set({
				currentIndex: nextIndex,
				currentQuestionStartedAt: null,
				score: totalScore,
				correctCount,
				finishedAt: finished ? now : null
			})
			.where(eq(quizSessions.id, sessionId));

		return {
			status: 'success',
			isCorrect,
			timedOut,
			correctOptionId: correctOption.id,
			explanation: quizCfg?.showExplanation !== false ? qRow.explanation : null,
			score: points,
			totalScore,
			correctCount,
			finished,
			nextIndex,
			totalQuestions: session.totalQuestions
		};
	});
}

export async function getSessionResult(
	sessionId: number,
	sessionToken: string | null,
	userId: number | undefined
): Promise<IQuizResultResponse> {
	const session = await verifySessionAccess(sessionId, sessionToken, userId);
	if (!session.finishedAt) {
		throw new QuizError(409, 'ยังเล่นเกมนี้ไม่จบ');
	}

	const [game] = await db
		.select({
			id: games.id,
			name: games.name,
			showExplanation: quizGames.showExplanation
		})
		.from(games)
		.innerJoin(quizGames, eq(quizGames.gameId, games.id))
		.where(eq(games.id, session.gameId));

	const qIds = session.questionOrder;
	const [qRows, oRows, answers, qMediaMap] = await Promise.all([
		qIds.length
			? db
					.select({
						id: quizQuestions.id,
						questionText: quizQuestions.questionText,
						explanation: quizQuestions.explanation
					})
					.from(quizQuestions)
					.where(inArray(quizQuestions.id, qIds))
			: Promise.resolve([]),
		qIds.length
			? db
					.select({
						id: quizOptions.id,
						questionId: quizOptions.questionId,
						optionText: quizOptions.optionText,
						isCorrect: quizOptions.isCorrect,
						orderIndex: quizOptions.orderIndex
					})
					.from(quizOptions)
					.where(and(inArray(quizOptions.questionId, qIds), isNull(quizOptions.deletedAt)))
					.orderBy(asc(quizOptions.orderIndex), asc(quizOptions.id))
			: Promise.resolve([]),
		db
			.select()
			.from(quizSessionAnswers)
			.where(eq(quizSessionAnswers.sessionId, sessionId)),
		loadMediaForQuestions(qIds)
	]);

	const oMediaMap = await loadMediaForOptions(oRows.map((o) => o.id));
	const qById = new Map(qRows.map((q) => [q.id, q]));
	const aByQ = new Map(answers.map((a) => [a.questionId, a]));
	const oByQ = new Map<number, typeof oRows>();
	for (const o of oRows) {
		const list = oByQ.get(o.questionId) ?? [];
		list.push(o);
		oByQ.set(o.questionId, list);
	}

	const items: IQuizResultItem[] = qIds.map((qId, idx) => {
		const q = qById.get(qId);
		const a = aByQ.get(qId);
		const opts = oByQ.get(qId) ?? [];
		const correct = opts.find((o) => o.isCorrect);
		return {
			questionId: qId,
			order: idx + 1,
			questionText: q?.questionText ?? null,
			explanation: game?.showExplanation !== false ? (q?.explanation ?? null) : null,
			questionMedia: qMediaMap.get(qId) ?? [],
			options: opts.map((o) => ({
				id: o.id,
				text: o.optionText,
				isCorrect: o.isCorrect,
				media: oMediaMap.get(o.id) ?? []
			})),
			selectedOptionId: a?.selectedOptionId ?? null,
			correctOptionId: correct?.id ?? null,
			isCorrect: a?.isCorrect ?? false,
			timedOut: a ? a.selectedOptionId === null : true,
			score: a?.score ?? 0,
			timeTakenMs: a?.timeTakenMs ?? null
		};
	});

	return {
		status: 'success',
		gameId: session.gameId,
		gameName: game?.name ?? 'Quiz',
		score: session.score,
		maxScore: session.totalQuestions * SCORE_CORRECT,
		correctCount: session.correctCount,
		totalQuestions: session.totalQuestions,
		finishedAt: session.finishedAt.toISOString(),
		items
	};
}
