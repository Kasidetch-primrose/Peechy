import type { Player, PoolImage } from './types.js';

// What clients may see of the server's state. The pool holds answers and hints, so pictures
// are only ever sent through these shapes.

export type ScoreMap = Record<string, { guess: number; upload: number }>;

export function scoresOf(players: Player[]): ScoreMap {
	return Object.fromEntries(players.map((p) => [p.id, { guess: p.guessScore, upload: p.uploadScore }]));
}

/** The picture being played, as every player sees it: no answer, only how many hints exist. */
export function publicImage(image: PoolImage, players: Map<string, Player>) {
	return {
		id: image.id,
		imageUrl: image.url,
		hintCount: image.hints.length,
		uploaderId: image.uploaderId,
		uploaderName: players.get(image.uploaderId)?.name ?? 'ผู้เล่น'
	};
}

/** A picture as its own uploader sees it in the lobby (to check or edit it). */
export function ownImage(image: PoolImage) {
	return { id: image.id, url: image.url, answer: image.answer, hints: image.hints };
}

/** How many pictures each player has put in — all the lobby shows about others' pictures. */
export function poolCounts(images: PoolImage[]): Record<string, number> {
	const counts: Record<string, number> = {};
	for (const image of images) counts[image.uploaderId] = (counts[image.uploaderId] ?? 0) + 1;
	return counts;
}

/** How many of each player's pictures still have no answer (never what the answers are). */
export function poolMissing(images: PoolImage[]): Record<string, number> {
	const missing: Record<string, number> = {};
	for (const image of images) {
		if (!image.answer.trim()) missing[image.uploaderId] = (missing[image.uploaderId] ?? 0) + 1;
	}
	return missing;
}

/** The lobby's pool summary, sent to the whole room whenever the pool changes. */
export function poolSummary(images: PoolImage[]) {
	return { counts: poolCounts(images), missing: poolMissing(images) };
}

/** Per-picture results once a picture's round is over (answers are public by then). */
export function roundSummaries(images: PoolImage[]) {
	return images
		.filter((image) => image.status === 'done' && image.result)
		.sort((a, b) => a.result!.round - b.result!.round)
		.map((image) => ({
			round: image.result!.round,
			imageId: image.id,
			imageUrl: image.url,
			answer: image.answer,
			uploaderId: image.uploaderId,
			solverId: image.result!.solverId,
			revealed: image.result!.revealed,
			guessScore: image.result!.guessScore,
			uploaderScore: image.result!.uploaderScore
		}));
}
