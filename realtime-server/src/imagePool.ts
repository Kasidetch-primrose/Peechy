import type { PoolImage } from './types.js';

// Choosing the next picture, and checking what players put into the pool.

/**
 * Picks the next picture from the unplayed ones:
 * 1. prefer a different uploader from the previous picture (so that player gets to play
 *    again); fall back to the same uploader when nobody else has pictures left;
 * 2. among those, take from the uploader with the most pictures still waiting (ties at
 *    random), so a big pile gets spread out instead of being left for a streak at the end;
 * 3. a random picture of that uploader.
 */
export function pickNextImage(
	pending: readonly PoolImage[],
	previousUploaderId: string,
	rand: () => number = Math.random
): PoolImage | null {
	if (pending.length === 0) return null;

	const others = pending.filter((image) => image.uploaderId !== previousUploaderId);
	const candidates = others.length > 0 ? others : pending;

	const byUploader = new Map<string, PoolImage[]>();
	for (const image of candidates) {
		const list = byUploader.get(image.uploaderId) ?? [];
		list.push(image);
		byUploader.set(image.uploaderId, list);
	}

	const most = Math.max(...[...byUploader.values()].map((list) => list.length));
	const biggest = [...byUploader.values()].filter((list) => list.length === most);
	const pile = biggest[Math.floor(rand() * biggest.length)];
	return pile[Math.floor(rand() * pile.length)];
}

export const MAX_ANSWER_LENGTH = 100;
export const MAX_HINTS = 5;
export const MAX_HINT_LENGTH = 120;
export const MAX_IMAGES_PER_ROOM = 60;

/** Pictures must be files this app uploaded to its own storage. */
export function isAllowedImageUrl(url: unknown): url is string {
	if (typeof url !== 'string' || url.length > 500) return false;
	const base = process.env.R2_PUBLIC_URL?.replace(/\/$/, '');
	return base ? url.startsWith(`${base}/`) : url.startsWith('https://');
}

function cleanText(value: unknown, max: number): string {
	if (typeof value !== 'string') return '';
	return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

/**
 * Answer + hints as typed by the uploader, tidied; or a Thai error message. The answer may
 * still be empty here (pictures go into the pool before they get one) — `hasAnswer` is what
 * readiness and the game start check.
 */
export function cleanImageText(input: {
	answer?: unknown;
	hints?: unknown;
}): { answer: string; hints: string[] } | { error: string } {
	const answer = cleanText(input.answer, MAX_ANSWER_LENGTH);
	const rawHints = Array.isArray(input.hints) ? input.hints : [];
	if (rawHints.length > MAX_HINTS) return { error: `ใส่คำใบ้ได้ไม่เกิน ${MAX_HINTS} ข้อ` };
	const hints = rawHints.map((hint) => cleanText(hint, MAX_HINT_LENGTH)).filter(Boolean);
	return { answer, hints };
}

export function hasAnswer(image: Pick<PoolImage, 'answer'>): boolean {
	return image.answer.trim().length > 0;
}
