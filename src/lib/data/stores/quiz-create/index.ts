import { writable, get } from 'svelte/store';
import { goto } from '$app/navigation';
import QuizService from '$lib/data/services/quiz';
import MediaService from '$lib/data/services/media';
import type { IMediaItem, MediaKind } from '$lib/data/interface/media';
import type { IQuizMediaInput, IQuizSaveInput } from '$lib/data/interface/quiz';

export const OPTION_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'] as const;
export const MAX_QUESTIONS = 100;
export const MAX_QUESTION_MEDIA = 1;
export const MAX_OPTION_MEDIA = 1;
export const MIN_OPTIONS = 2;
export const MAX_OPTIONS = 6;
export const MAX_QUESTION_TEXT = 500;
export const MAX_EXPLANATION = 1000;
export const MAX_OPTION_TEXT = 200;

export interface QuizMediaDraft {
	_id: string;
	kind: MediaKind;
	url: string;
	posterUrl?: string | null;
	originalName?: string | null;
	durationMs?: number | null;
	externalId?: string | null;
	isYoutube: boolean;
}

export interface QuizOptionDraft {
	_id: string;
	dbId?: number;
	text: string;
	isCorrect: boolean;
	media: QuizMediaDraft[];
}

export interface QuizQuestionDraft {
	_id: string;
	dbId?: number;
	questionText: string;
	explanation: string;
	timeLimit: string; // empty string = use game default
	media: QuizMediaDraft[];
	options: QuizOptionDraft[];
}

export interface QuizCreateState {
	name: string;
	description: string;
	isPublic: boolean;
	thumbnailUrl: string;
	thumbnailPreview: string;
	thumbnailStatus: 'idle' | 'uploading' | 'done' | 'error';
	thumbnailError: string;
	thumbnailPosition: { x: number; y: number };
	defaultTimeLimit: string; // empty string = unlimited
	shuffleQuestions: boolean;
	shuffleOptions: boolean;
	showExplanation: boolean;
	questions: QuizQuestionDraft[];
	loadingEdit: boolean;
	loadError: string;
	submitting: boolean;
	submitError: string;
	validationAttempted: boolean;
}

export function makeOption(isCorrect = false): QuizOptionDraft {
	return {
		_id: crypto.randomUUID(),
		text: '',
		isCorrect,
		media: []
	};
}

export function makeQuestion(): QuizQuestionDraft {
	return {
		_id: crypto.randomUUID(),
		questionText: '',
		explanation: '',
		timeLimit: '',
		media: [],
		options: [makeOption(true), makeOption(false), makeOption(false), makeOption(false)]
	};
}

export function mediaItemToDraft(item: IMediaItem): QuizMediaDraft {
	return {
		_id: crypto.randomUUID(),
		kind: item.kind,
		url: item.url,
		posterUrl: item.posterUrl,
		originalName: item.originalName,
		durationMs: item.durationMs,
		externalId: item.externalId,
		isYoutube: item.kind === 'youtube'
	};
}

function initialState(): QuizCreateState {
	return {
		name: '',
		description: '',
		isPublic: true,
		thumbnailUrl: '',
		thumbnailPreview: '',
		thumbnailStatus: 'idle',
		thumbnailError: '',
		thumbnailPosition: { x: 50, y: 50 },
		defaultTimeLimit: '',
		shuffleQuestions: false,
		shuffleOptions: false,
		showExplanation: true,
		questions: [makeQuestion()],
		loadingEdit: false,
		loadError: '',
		submitting: false,
		submitError: '',
		validationAttempted: false
	};
}

export const quizCreateStore = writable<QuizCreateState>(initialState());

export function resetQuizCreateStore() {
	quizCreateStore.set(initialState());
}

// ── Edit loader ──────────────────────────────────────────────────────────────
export async function loadQuizEdit(id: number) {
	quizCreateStore.update((s) => ({ ...s, loadingEdit: true, loadError: '' }));
	const creatorToken =
		typeof localStorage !== 'undefined'
			? (localStorage.getItem(`creator_token_${id}`) ?? undefined)
			: undefined;

	try {
		const res = await QuizService.getForEdit(id, creatorToken);
		if (res.status !== 'success') {
			quizCreateStore.update((s) => ({
				...s,
				loadError: res.error ?? 'ไม่สามารถโหลดเกม Quiz นี้ได้'
			}));
			return;
		}
		const doc = res.doc;
		quizCreateStore.set({
			...initialState(),
			name: doc.name,
			description: doc.description ?? '',
			isPublic: doc.isPublic,
			thumbnailUrl: doc.thumbnailUrl ?? '',
			thumbnailPreview: doc.thumbnailUrl ?? '',
			thumbnailStatus: doc.thumbnailUrl ? 'done' : 'idle',
			thumbnailPosition: {
				x: doc.thumbnailPositionX ?? 50,
				y: doc.thumbnailPositionY ?? 50
			},
			defaultTimeLimit: doc.defaultTimeLimit != null ? String(doc.defaultTimeLimit) : '',
			shuffleQuestions: doc.shuffleQuestions,
			shuffleOptions: doc.shuffleOptions,
			showExplanation: doc.showExplanation,
			questions: doc.questions.map((q) => ({
				_id: crypto.randomUUID(),
				dbId: q.id,
				questionText: q.questionText ?? '',
				explanation: q.explanation ?? '',
				timeLimit: q.timeLimit != null ? String(q.timeLimit) : '',
				media: q.media.map((m) => ({
					_id: crypto.randomUUID(),
					kind: m.kind,
					url: m.url,
					posterUrl: m.posterUrl,
					originalName: m.originalName,
					durationMs: m.durationMs,
					externalId: m.externalId,
					isYoutube: m.kind === 'youtube'
				})),
				options: q.options.map((o) => ({
					_id: crypto.randomUUID(),
					dbId: o.id,
					text: o.text ?? '',
					isCorrect: o.isCorrect,
					media: o.media.map((m) => ({
						_id: crypto.randomUUID(),
						kind: m.kind,
						url: m.url,
						posterUrl: m.posterUrl,
						originalName: m.originalName,
						durationMs: m.durationMs,
						externalId: m.externalId,
						isYoutube: m.kind === 'youtube'
					}))
				}))
			}))
		});
	} catch (e) {
		quizCreateStore.update((s) => ({
			...s,
			loadError: (e as Error).message || 'โหลดข้อมูลไม่สำเร็จ'
		}));
	} finally {
		quizCreateStore.update((s) => ({ ...s, loadingEdit: false }));
	}
}

// ── Cover thumbnail ──────────────────────────────────────────────────────────
export async function uploadQuizThumbnail(file: File) {
	const preview = URL.createObjectURL(file);
	quizCreateStore.update((s) => ({
		...s,
		thumbnailPreview: preview,
		thumbnailStatus: 'uploading',
		thumbnailError: ''
	}));
	try {
		const res = await MediaService.uploadMedia(file, { purpose: 'game-thumbnail' });
		quizCreateStore.update((s) => ({
			...s,
			thumbnailUrl: res.url,
			thumbnailPreview: res.url,
			thumbnailStatus: 'done',
			thumbnailError: ''
		}));
	} catch (e) {
		quizCreateStore.update((s) => ({
			...s,
			thumbnailStatus: 'error',
			thumbnailError: (e as Error).message || 'อัปโหลดภาพปกไม่สำเร็จ'
		}));
	}
}

export function setQuizThumbnailFromLibrary(url: string) {
	quizCreateStore.update((s) => ({
		...s,
		thumbnailUrl: url,
		thumbnailPreview: url,
		thumbnailStatus: 'done',
		thumbnailError: '',
		thumbnailPosition: { x: 50, y: 50 }
	}));
}

export function removeQuizThumbnail() {
	quizCreateStore.update((s) => ({
		...s,
		thumbnailUrl: '',
		thumbnailPreview: '',
		thumbnailStatus: 'idle',
		thumbnailError: '',
		thumbnailPosition: { x: 50, y: 50 }
	}));
}

// ── Questions CRUD ───────────────────────────────────────────────────────────
export function addQuestion() {
	quizCreateStore.update((s) => {
		if (s.questions.length >= MAX_QUESTIONS) return s;
		return { ...s, questions: [...s.questions, makeQuestion()] };
	});
}

export function duplicateQuestion(qId: string) {
	quizCreateStore.update((s) => {
		if (s.questions.length >= MAX_QUESTIONS) return s;
		const idx = s.questions.findIndex((q) => q._id === qId);
		if (idx === -1) return s;
		const src = s.questions[idx];
		const copy: QuizQuestionDraft = {
			_id: crypto.randomUUID(),
			questionText: src.questionText,
			explanation: src.explanation,
			timeLimit: src.timeLimit,
			media: src.media.map((m) => ({ ...m, _id: crypto.randomUUID() })),
			options: src.options.map((o) => ({
				_id: crypto.randomUUID(),
				text: o.text,
				isCorrect: o.isCorrect,
				media: o.media.map((m) => ({ ...m, _id: crypto.randomUUID() }))
			}))
		};
		const next = [...s.questions];
		next.splice(idx + 1, 0, copy);
		return { ...s, questions: next };
	});
}

export function removeQuestion(qId: string) {
	quizCreateStore.update((s) => ({
		...s,
		questions: s.questions.length > 1 ? s.questions.filter((q) => q._id !== qId) : s.questions
	}));
}

export function moveQuestion(fromIdx: number, toIdx: number) {
	quizCreateStore.update((s) => {
		if (toIdx < 0 || toIdx >= s.questions.length || fromIdx === toIdx) return s;
		const next = [...s.questions];
		const [item] = next.splice(fromIdx, 1);
		next.splice(toIdx, 0, item);
		return { ...s, questions: next };
	});
}

export function updateQuestionField<K extends keyof QuizQuestionDraft>(
	qId: string,
	field: K,
	value: QuizQuestionDraft[K]
) {
	quizCreateStore.update((s) => ({
		...s,
		questions: s.questions.map((q) => (q._id === qId ? { ...q, [field]: value } : q))
	}));
}

export function addMediaToQuestion(qId: string, items: IMediaItem[]): string | null {
	let warning: string | null = null;
	quizCreateStore.update((s) => ({
		...s,
		questions: s.questions.map((q) => {
			if (q._id !== qId) return q;
			const room = MAX_QUESTION_MEDIA - q.media.length;
			if (room <= 0) {
				warning = `คำถามนี้ใส่สื่อครบ ${MAX_QUESTION_MEDIA} รายการแล้ว`;
				return q;
			}
			const toAdd = items.slice(0, room).map(mediaItemToDraft);
			if (items.length > room) warning = `เพิ่มได้เพียง ${room} รายการ (สูงสุด ${MAX_QUESTION_MEDIA} รายการต่อข้อ)`;
			return { ...q, media: [...q.media, ...toAdd] };
		})
	}));
	return warning;
}

export function removeQuestionMedia(qId: string, mediaDraftId: string) {
	quizCreateStore.update((s) => ({
		...s,
		questions: s.questions.map((q) =>
			q._id === qId ? { ...q, media: q.media.filter((m) => m._id !== mediaDraftId) } : q
		)
	}));
}

export function moveQuestionMedia(qId: string, fromIdx: number, toIdx: number) {
	quizCreateStore.update((s) => ({
		...s,
		questions: s.questions.map((q) => {
			if (q._id !== qId || toIdx < 0 || toIdx >= q.media.length) return q;
			const media = [...q.media];
			const [moved] = media.splice(fromIdx, 1);
			media.splice(toIdx, 0, moved);
			return { ...q, media };
		})
	}));
}

// ── Options CRUD ─────────────────────────────────────────────────────────────
export function addOption(qId: string) {
	quizCreateStore.update((s) => ({
		...s,
		questions: s.questions.map((q) => {
			if (q._id !== qId || q.options.length >= MAX_OPTIONS) return q;
			return { ...q, options: [...q.options, makeOption(false)] };
		})
	}));
}

export function removeOption(qId: string, oId: string) {
	quizCreateStore.update((s) => ({
		...s,
		questions: s.questions.map((q) => {
			if (q._id !== qId || q.options.length <= MIN_OPTIONS) return q;
			const filtered = q.options.filter((o) => o._id !== oId);
			if (!filtered.some((o) => o.isCorrect) && filtered[0]) {
				filtered[0] = { ...filtered[0], isCorrect: true };
			}
			return { ...q, options: filtered };
		})
	}));
}

export function setCorrectOption(qId: string, oId: string) {
	quizCreateStore.update((s) => ({
		...s,
		questions: s.questions.map((q) =>
			q._id === qId
				? { ...q, options: q.options.map((o) => ({ ...o, isCorrect: o._id === oId })) }
				: q
		)
	}));
}

export function updateOptionText(qId: string, oId: string, text: string) {
	quizCreateStore.update((s) => ({
		...s,
		questions: s.questions.map((q) =>
			q._id === qId
				? { ...q, options: q.options.map((o) => (o._id === oId ? { ...o, text } : o)) }
				: q
		)
	}));
}

export function addMediaToOption(qId: string, oId: string, items: IMediaItem[]): string | null {
	let warning: string | null = null;
	quizCreateStore.update((s) => ({
		...s,
		questions: s.questions.map((q) => {
			if (q._id !== qId) return q;
			return {
				...q,
				options: q.options.map((o) => {
					if (o._id !== oId) return o;
					const room = MAX_OPTION_MEDIA - o.media.length;
					if (room <= 0) {
						warning = `ตัวเลือกใส่สื่อครบ ${MAX_OPTION_MEDIA} รายการแล้ว`;
						return o;
					}
					const toAdd = items.slice(0, room).map(mediaItemToDraft);
					if (items.length > room) warning = `เพิ่มได้เพียง ${room} รายการ (สูงสุด ${MAX_OPTION_MEDIA} รายการต่อตัวเลือก)`;
					return { ...o, media: [...o.media, ...toAdd] };
				})
			};
		})
	}));
	return warning;
}

export function removeOptionMedia(qId: string, oId: string, mediaDraftId: string) {
	quizCreateStore.update((s) => ({
		...s,
		questions: s.questions.map((q) =>
			q._id === qId
				? {
						...q,
						options: q.options.map((o) =>
							o._id === oId ? { ...o, media: o.media.filter((m) => m._id !== mediaDraftId) } : o
						)
					}
				: q
		)
	}));
}

// ── Validation ───────────────────────────────────────────────────────────────
function validateTimeStr(v: string, label: string): string | null {
	const t = v.trim();
	if (!t) return null;
	const n = Number(t);
	if (!Number.isInteger(n) || n < 5 || n > 300) return `${label}ต้องเป็นจำนวนเต็ม 5–300 วินาที`;
	return null;
}

export function validateQuestion(q: QuizQuestionDraft): string[] {
	const errs: string[] = [];
	const text = q.questionText.trim();
	if (!text && q.media.length === 0) errs.push('ต้องมีข้อความคำถามหรือสื่ออย่างน้อย 1 อย่าง');
	if (text.length > MAX_QUESTION_TEXT) errs.push(`ข้อความคำถามยาวเกิน ${MAX_QUESTION_TEXT} ตัวอักษร`);
	if (q.explanation.trim().length > MAX_EXPLANATION) {
		errs.push(`คำอธิบายเฉลยยาวเกิน ${MAX_EXPLANATION} ตัวอักษร`);
	}
	const tErr = validateTimeStr(q.timeLimit, 'เวลาจำกัด');
	if (tErr) errs.push(tErr);
	if (q.options.length < MIN_OPTIONS || q.options.length > MAX_OPTIONS) {
		errs.push(`ต้องมีตัวเลือก ${MIN_OPTIONS}–${MAX_OPTIONS} ข้อ`);
	}
	const correctCount = q.options.filter((o) => o.isCorrect).length;
	if (correctCount !== 1) errs.push('ต้องเลือกคำตอบที่ถูกต้อง 1 ข้อ');
	q.options.forEach((o, i) => {
		const oText = o.text.trim();
		if (!oText && o.media.length === 0) {
			errs.push(`ตัวเลือก ${OPTION_LETTERS[i]}: ต้องมีข้อความหรือสื่ออย่างน้อย 1 อย่าง`);
		}
		if (oText.length > MAX_OPTION_TEXT) {
			errs.push(`ตัวเลือก ${OPTION_LETTERS[i]}: ข้อความยาวเกิน ${MAX_OPTION_TEXT} ตัวอักษร`);
		}
	});
	return errs;
}

function toMediaInput(m: QuizMediaDraft): IQuizMediaInput {
	return m.isYoutube ? { youtubeUrl: m.url } : { url: m.url };
}

export async function submitQuiz(editId: number | null) {
	const s = get(quizCreateStore);
	quizCreateStore.update((st) => ({ ...st, validationAttempted: true, submitError: '' }));

	if (!s.name.trim()) {
		quizCreateStore.update((st) => ({ ...st, submitError: 'กรุณาใส่ชื่อเกม' }));
		return;
	}
	if (s.thumbnailStatus === 'uploading') {
		quizCreateStore.update((st) => ({ ...st, submitError: 'กรุณารอให้อัปโหลดภาพปกเสร็จก่อน' }));
		return;
	}
	const defaultTimeErr = validateTimeStr(s.defaultTimeLimit, 'เวลาเริ่มต้น');
	if (defaultTimeErr) {
		quizCreateStore.update((st) => ({ ...st, submitError: defaultTimeErr }));
		return;
	}
	const firstBadIdx = s.questions.findIndex((q) => validateQuestion(q).length > 0);
	if (firstBadIdx !== -1) {
		quizCreateStore.update((st) => ({
			...st,
			submitError: `กรุณาตรวจสอบข้อมูลข้อที่ ${firstBadIdx + 1}`
		}));
		return;
	}

	const creatorToken =
		editId && typeof localStorage !== 'undefined'
			? (localStorage.getItem(`creator_token_${editId}`) ?? undefined)
			: undefined;

	const payload: IQuizSaveInput = {
		name: s.name.trim(),
		description: s.description.trim() || undefined,
		isPublic: s.isPublic,
		thumbnailUrl: s.thumbnailUrl || null,
		thumbnailPositionX: s.thumbnailPosition.x,
		thumbnailPositionY: s.thumbnailPosition.y,
		defaultTimeLimit: s.defaultTimeLimit.trim() ? Number(s.defaultTimeLimit.trim()) : null,
		shuffleQuestions: s.shuffleQuestions,
		shuffleOptions: s.shuffleOptions,
		showExplanation: s.showExplanation,
		creatorToken,
		questions: s.questions.map((q) => ({
			id: q.dbId,
			questionText: q.questionText.trim() || null,
			explanation: q.explanation.trim() || null,
			timeLimit: q.timeLimit.trim() ? Number(q.timeLimit.trim()) : null,
			media: q.media.map(toMediaInput),
			options: q.options.map((o) => ({
				id: o.dbId,
				text: o.text.trim() || null,
				isCorrect: o.isCorrect,
				media: o.media.map(toMediaInput)
			}))
		}))
	};

	quizCreateStore.update((st) => ({ ...st, submitting: true }));
	try {
		if (editId) {
			const res = await QuizService.update(editId, payload);
			if (res.status !== 'success') {
				quizCreateStore.update((st) => ({
					...st,
					submitError: res.error ?? 'บันทึกเกมไม่สำเร็จ'
				}));
				return;
			}
			goto(`/game/detail/${editId}`);
		} else {
			const res = await QuizService.create(payload);
			if (res.status !== 'success') {
				quizCreateStore.update((st) => ({
					...st,
					submitError: res.error ?? 'สร้างเกมไม่สำเร็จ'
				}));
				return;
			}
			if (res.doc.creatorToken && typeof localStorage !== 'undefined') {
				localStorage.setItem(`creator_token_${res.doc.id}`, res.doc.creatorToken);
			}
			goto(`/game/detail/${res.doc.id}`);
		}
	} catch (e) {
		quizCreateStore.update((st) => ({
			...st,
			submitError: (e as Error).message || 'เกิดข้อผิดพลาดในการบันทึก'
		}));
	} finally {
		quizCreateStore.update((st) => ({ ...st, submitting: false }));
	}
}
