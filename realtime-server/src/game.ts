import type { Server } from 'socket.io';
import * as rooms from './roomManager.js';
import { persistMultiplayerResults } from './db.js';
import { checkGuess } from './checkGuess.js';
import { computeGuessScore, computeUploaderScore, hintPenalty } from './scoring.js';
import { hasAnswer, pickNextImage } from './imagePool.js';
import { nextEligibleIndex } from './turnOrder.js';
import { withRoomLock } from './roomLock.js';
import { ownImage, poolCounts, poolMissing, poolSummary, publicImage, roundSummaries, scoresOf } from './view.js';
import type { Player, PoolImage, RoomState, TurnState } from './types.js';

// Pool mode: players put their own pictures into the room's pool. Each picture is one image
// round that everyone plays in turn — except its uploader, who already knows the answer —
// until someone solves it or the room's reveal budget runs out. Then the next picture is
// drawn, preferring a different uploader so the last one gets back in.
//
// Every exported function runs under the room's lock (roomLock.ts); the internal ones assume
// they already hold it. Timers are in memory (single process) and re-take the lock when
// they fire, ignoring themselves if something replaced them meanwhile.

const REVEAL_ANSWER_SEC = 5;
const PREPARE_BREAK_SEC = 3;
const MAX_GUESS_LENGTH = 100;
// How long a dropped player keeps their place (see Player.disconnectedAt).
const RECONNECT_GRACE_SEC = 15;

const roomTimers = new Map<string, { handle: NodeJS.Timeout; token: symbol }>();

export function lockRoom<T>(code: string, fn: () => Promise<T>): Promise<T> {
	return withRoomLock(`game:${code}`, fn);
}

function run(code: string, fn: () => Promise<void>): Promise<void> {
	return lockRoom(code, fn).catch((err) => console.error(`[game ${code}]`, err));
}

function clearTimer(code: string) {
	const timer = roomTimers.get(code);
	if (timer) clearTimeout(timer.handle);
	roomTimers.delete(code);
}

function schedule(code: string, seconds: number, fn: () => Promise<void>) {
	clearTimer(code);
	const token = Symbol(code);
	const handle = setTimeout(() => {
		void run(code, async () => {
			if (roomTimers.get(code)?.token !== token) return; // replaced or cleared while waiting
			roomTimers.delete(code);
			await fn();
		});
	}, seconds * 1000);
	roomTimers.set(code, { handle, token });
}

function isGuestId(playerId: string): boolean {
	return playerId.startsWith('guest_');
}

function shuffle<T>(items: T[]): T[] {
	const out = [...items];
	for (let i = out.length - 1; i > 0; i--) {
		const j = Math.floor(Math.random() * (i + 1));
		[out[i], out[j]] = [out[j], out[i]];
	}
	return out;
}

function playerMap(players: Player[]) {
	return new Map(players.map((p) => [p.id, p]));
}

/** Connected, or dropped less than RECONNECT_GRACE_SEC ago (probably refreshing). */
function isAround(player: Player | undefined, now = Date.now()): boolean {
	if (!player) return false;
	if (player.connected) return true;
	return player.disconnectedAt !== undefined && now - player.disconnectedAt < RECONNECT_GRACE_SEC * 1000;
}

/** May `playerId` take a turn on a picture uploaded by `uploaderId`? */
function eligibleFor(uploaderId: string, players: Map<string, Player>) {
	return (playerId: string) => playerId !== uploaderId && isAround(players.get(playerId));
}

/**
 * (Re)arms the current turn's clock. A connected player gets whatever is left of the turn; a
 * dropped one only until their grace period runs out, so the room never waits on someone
 * who is really gone.
 */
async function armTurnTimer(io: Server, code: string, room: RoomState, turn: TurnState): Promise<void> {
	const now = Date.now();
	let endsAt = turn.startedAt + room.turnDurationSec * 1000;
	const player = await rooms.getPlayer(code, turn.playerId);
	if (player && !player.connected) {
		endsAt = Math.min(endsAt, (player.disconnectedAt ?? now) + RECONNECT_GRACE_SEC * 1000);
	}
	schedule(code, Math.max(0, endsAt - now) / 1000, () => handleTurnTimeout(io, code));
}

function totalTiles(room: RoomState) {
	return room.gridSize * room.gridSize;
}

// ── Lobby → game ───────────────────────────────────────────────────────────

/** Host starts the game. Returns an error message for the host, or null. */
export function startGame(io: Server, code: string, playerId: string): Promise<string | null> {
	return lockRoom(code, async () => {
		const room = await rooms.getRoom(code);
		if (!room) return 'ไม่พบห้องนี้';
		if (room.hostId !== playerId) return 'เฉพาะหัวห้องเท่านั้นที่เริ่มเกมได้';
		if (room.status !== 'lobby') return 'เกมเริ่มไปแล้ว';

		const players = await rooms.getAllPlayers(code);
		const online = players.filter((p) => p.connected);
		if (online.length < 2) return 'ต้องมีผู้เล่นอย่างน้อย 2 คน';
		const names = (list: Player[]) => list.map((p) => p.name).join(', ');

		// Every picture of someone still here needs an answer. A player who dropped out of the
		// lobby can't finish theirs, so their unanswered pictures are left out instead of
		// holding the room hostage.
		const allImages = await rooms.getImages(code);
		const onlineIds = new Set(online.map((p) => p.id));
		const unanswered = allImages.filter((i) => !hasAnswer(i));
		const blocking = online.filter((p) => unanswered.some((i) => i.uploaderId === p.id));
		if (blocking.length > 0) return `ยังมีรูปที่ไม่ได้ใส่คำตอบ (ของ ${names(blocking)})`;

		const notReady = online.filter((p) => p.id !== room.hostId && !p.ready);
		if (notReady.length > 0) return `รอให้ทุกคนกดพร้อมก่อน (${names(notReady)})`;

		for (const image of unanswered) {
			if (!onlineIds.has(image.uploaderId)) await rooms.removeImage(code, image.id);
		}
		const images = allImages.filter(hasAnswer);
		if (images.length === 0) return 'ยังไม่มีรูปในกองกลาง อัปโหลดอย่างน้อย 1 รูป';

		// Everyone in the room is in the queue, including anyone mid-refresh: a disconnected
		// player is skipped turn by turn, not dropped for the whole game.
		const queue = shuffle(players.map((p) => p.id));
		await rooms.setQueue(code, queue);
		await rooms.updateRoom(code, {
			status: 'playing',
			roundNumber: 0,
			currentImageId: '',
			currentUploaderId: '',
			currentTurnPlayerIndex: -1,
			globalRevealedTiles: [],
			revealedHintCount: 0
		});

		io.to(code).emit('game:started', { queueOrder: queue, totalImages: images.length });
		await beginNextImage(io, code);
		return null;
	});
}

// Draws the next picture and announces it; the first turn starts after a short break.
async function beginNextImage(io: Server, code: string): Promise<void> {
	const room = await rooms.getRoom(code);
	if (!room || room.status !== 'playing') return;

	const images = await rooms.getImages(code);
	const next = pickNextImage(
		images.filter((image) => image.status === 'pending'),
		room.currentUploaderId
	);
	if (!next) {
		await finishGame(io, code);
		return;
	}

	const players = playerMap(await rooms.getAllPlayers(code));
	const queue = await rooms.getQueue(code);
	const isEligible = eligibleFor(next.uploaderId, players);
	const eligibleCount = queue.filter(isEligible).length;

	await rooms.setImage(code, { ...next, status: 'playing' });
	await rooms.clearTurn(code);
	const roundNumber = room.roundNumber + 1;
	await rooms.updateRoom(code, {
		currentImageId: next.id,
		currentUploaderId: next.uploaderId,
		roundEligibleCount: Math.max(1, eligibleCount),
		roundNumber,
		globalRevealedTiles: [],
		revealedHintCount: 0
	});

	const nextIndex = nextEligibleIndex(queue, room.currentTurnPlayerIndex, isEligible);
	io.to(code).emit('image:advanced', {
		roundNumber,
		totalImages: images.length,
		image: publicImage(next, players),
		scores: scoresOf([...players.values()])
	});
	io.to(code).emit('round:prepare', {
		nextPlayerId: nextIndex === null ? null : queue[nextIndex],
		breakSec: PREPARE_BREAK_SEC
	});

	schedule(code, PREPARE_BREAK_SEC, () => startTurn(io, code));
}

/** Why a turn ended: the clock ran out, or the player used their tile and both guesses. */
type TurnEndReason = 'timeout' | 'done';

// `again`: this turn follows straight on from the same player's last one (no break), and why
// that one ended — clients show a short notice since there is no "next player" banner.
async function startTurn(io: Server, code: string, again?: TurnEndReason): Promise<void> {
	const room = await rooms.getRoom(code);
	if (!room || room.status !== 'playing' || !room.currentImageId) return;
	const image = await rooms.getImage(code, room.currentImageId);
	if (!image || image.status !== 'playing') return;

	const queue = await rooms.getQueue(code);
	const players = playerMap(await rooms.getAllPlayers(code));
	const index = nextEligibleIndex(queue, room.currentTurnPlayerIndex, eligibleFor(image.uploaderId, players));
	if (index === null) {
		// Nobody but the uploader is around: show the answer and move on.
		await endRound(io, code, null);
		return;
	}

	const playerId = queue[index];
	const startedAt = Date.now();
	const turn: TurnState = { playerId, startedAt, tileOpened: false, guessAttempts: 0 };
	await rooms.setTurn(code, turn);
	await rooms.updateRoom(code, { currentTurnPlayerIndex: index });

	io.to(code).emit('turn:started', {
		playerId,
		turnDurationSec: room.turnDurationSec,
		startedAt,
		...(again ? { again } : {})
	});
	await armTurnTimer(io, code, room, turn);
}

// ── Turn actions ────────────────────────────────────────────────────────────

async function loadTurnContext(code: string, playerId: string) {
	const room = await rooms.getRoom(code);
	if (!room || room.status !== 'playing' || !room.currentImageId) return null;
	const turn = await rooms.getTurn(code);
	if (!turn || turn.playerId !== playerId) return null;
	const image = await rooms.getImage(code, room.currentImageId);
	if (!image || image.status !== 'playing') return null;
	return { room, turn, image };
}

export function revealTile(io: Server, code: string, playerId: string, tileIndex: unknown): Promise<void> {
	return run(code, async () => {
		const ctx = await loadTurnContext(code, playerId);
		if (!ctx || ctx.turn.tileOpened) return;
		const { room, turn, image } = ctx;
		if (
			typeof tileIndex !== 'number' ||
			!Number.isInteger(tileIndex) ||
			tileIndex < 0 ||
			tileIndex >= totalTiles(room) ||
			room.globalRevealedTiles.includes(tileIndex)
		) {
			return;
		}

		const roundEnded = await applyTileReveal(io, code, room, image, tileIndex, playerId, false);
		if (roundEnded) return;

		const updated = { ...turn, tileOpened: true };
		await rooms.setTurn(code, updated);
		if (updated.guessAttempts >= 2) await endTurnAndAdvance(io, code, 'done');
	});
}

export function submitGuess(io: Server, code: string, playerId: string, guess: unknown): Promise<void> {
	return run(code, async () => {
		const ctx = await loadTurnContext(code, playerId);
		if (!ctx || ctx.turn.guessAttempts >= 2) return;
		const { turn, image } = ctx;
		const text = typeof guess === 'string' ? guess.trim().slice(0, MAX_GUESS_LENGTH) : '';
		if (!text) return;

		const outcome = checkGuess(text, image.answer);
		const updated = { ...turn, guessAttempts: (turn.guessAttempts + 1) as 0 | 1 | 2 };
		await rooms.setTurn(code, updated);
		io.to(code).emit('guess:result', { playerId, guessText: text, result: outcome });

		if (outcome === 'correct') {
			await endRound(io, code, playerId);
			return;
		}
		if (updated.guessAttempts >= 2 && updated.tileOpened) await endTurnAndAdvance(io, code, 'done');
	});
}

export function useHint(io: Server, code: string, playerId: string): Promise<void> {
	return run(code, async () => {
		const ctx = await loadTurnContext(code, playerId);
		if (!ctx) return;
		const { room, image } = ctx;

		// Hints open in order, shared by everyone for the rest of this picture.
		const index = room.revealedHintCount;
		if (index >= image.hints.length) return;

		const penalty = hintPenalty(totalTiles(room));
		const player = await rooms.getPlayer(code, playerId);
		if (player) {
			player.guessScore = Math.max(0, player.guessScore - penalty);
			await rooms.setPlayer(code, player);
		}
		await rooms.updateRoom(code, { revealedHintCount: index + 1 });

		io.to(code).emit('turn:hintUsed', {
			playerId,
			hintId: index,
			hint: image.hints[index],
			orderIndex: index,
			penalty,
			scores: scoresOf(await rooms.getAllPlayers(code))
		});
	});
}

// Opens one tile. Returns true when that was the last hidden tile (round over).
async function applyTileReveal(
	io: Server,
	code: string,
	room: RoomState,
	image: PoolImage,
	tileIndex: number,
	revealedBy: string,
	forced: boolean
): Promise<boolean> {
	const tiles = [...room.globalRevealedTiles, tileIndex];
	await rooms.updateRoom(code, { globalRevealedTiles: tiles });
	io.to(code).emit(forced ? 'turn:forceReveal' : 'tile:revealed', { tileIndex, revealedBy });

	if (tiles.length >= totalTiles(room)) {
		// Every tile is open and nobody solved it: show the answer, no points.
		await endRound(io, code, null);
		return true;
	}
	return false;
}

// The turn ran out (or its player dropped): if they never opened a tile, open a random one
// for them so the picture keeps moving, then pass the turn on.
async function handleTurnTimeout(io: Server, code: string): Promise<void> {
	const room = await rooms.getRoom(code);
	const turn = await rooms.getTurn(code);
	if (!room || !turn || room.status !== 'playing') return;
	const image = await rooms.getImage(code, room.currentImageId);
	if (!image || image.status !== 'playing') return;

	if (!turn.tileOpened) {
		const remaining = Array.from({ length: totalTiles(room) }, (_, i) => i).filter(
			(i) => !room.globalRevealedTiles.includes(i)
		);
		if (remaining.length > 0) {
			const tile = remaining[Math.floor(Math.random() * remaining.length)];
			const roundEnded = await applyTileReveal(io, code, room, image, tile, turn.playerId, true);
			if (roundEnded) return;
		}
	}

	await endTurnAndAdvance(io, code, 'timeout');
}

// Same picture, next player (skipping the uploader and anyone offline), after a short break.
// When the turn comes straight back to the same player (they are the only one who may guess
// this picture: a 2-player game, or everyone else dropped), there is nobody to hand over to,
// so their next turn starts at once — no break, no "next player" banner.
async function endTurnAndAdvance(io: Server, code: string, reason: TurnEndReason): Promise<void> {
	const room = await rooms.getRoom(code);
	if (!room || room.status !== 'playing') return;
	await rooms.clearTurn(code);

	const queue = await rooms.getQueue(code);
	const players = playerMap(await rooms.getAllPlayers(code));
	const index = nextEligibleIndex(queue, room.currentTurnPlayerIndex, eligibleFor(room.currentUploaderId, players));
	if (index === null) {
		await endRound(io, code, null);
		return;
	}
	if (index === room.currentTurnPlayerIndex) {
		await startTurn(io, code, reason);
		return;
	}

	io.to(code).emit('round:prepare', { nextPlayerId: queue[index], breakSec: PREPARE_BREAK_SEC });
	schedule(code, PREPARE_BREAK_SEC, () => startTurn(io, code));
}

// The picture is solved (solverId) or exhausted (null): score it, show the answer for a
// beat, then draw the next picture. Safe to reach twice — only a 'playing' picture ends.
async function endRound(io: Server, code: string, solverId: string | null): Promise<void> {
	const room = await rooms.getRoom(code);
	if (!room) return;
	const image = await rooms.getImage(code, room.currentImageId);
	if (!image || image.status !== 'playing') return;

	clearTimer(code);
	await rooms.clearTurn(code);

	const total = totalTiles(room);
	const revealed = room.globalRevealedTiles.length;
	const solved = solverId !== null;
	const guessScore = solved ? computeGuessScore(revealed, total) : 0;
	const uploaderScore = computeUploaderScore(solved, revealed, total, room.roundEligibleCount);

	if (solverId) {
		const solver = await rooms.getPlayer(code, solverId);
		if (solver) await rooms.setPlayer(code, { ...solver, guessScore: solver.guessScore + guessScore });
	}
	if (uploaderScore > 0) {
		// Uploaders score even if they have since dropped: the picture still did its job.
		const uploader = await rooms.getPlayer(code, image.uploaderId);
		if (uploader) await rooms.setPlayer(code, { ...uploader, uploadScore: uploader.uploadScore + uploaderScore });
	}

	await rooms.setImage(code, {
		...image,
		status: 'done',
		result: { round: room.roundNumber, solverId, revealed, guessScore, uploaderScore }
	});

	io.to(code).emit('round:revealAnswer', {
		answer: image.answer,
		imageUrl: image.url,
		solverId,
		guessScore,
		uploaderId: image.uploaderId,
		uploaderScore,
		revealed,
		scores: scoresOf(await rooms.getAllPlayers(code)),
		revealSec: REVEAL_ANSWER_SEC
	});

	schedule(code, REVEAL_ANSWER_SEC, () => beginNextImage(io, code));
}

async function finishGame(io: Server, code: string): Promise<void> {
	clearTimer(code);
	await rooms.clearTurn(code);
	await rooms.updateRoom(code, { status: 'finished', currentImageId: '' });

	const room = await rooms.getRoom(code);
	const players = await rooms.getAllPlayers(code);
	const images = await rooms.getImages(code);
	const ranking = [...players].sort(
		(a, b) => b.guessScore + b.uploadScore - (a.guessScore + a.uploadScore)
	);

	io.to(code).emit('game:finished', {
		finalScores: scoresOf(players),
		winnerId: ranking[0]?.id ?? null,
		rounds: roundSummaries(images)
	});

	if (!room) return;
	// Ranks count every player; only logged-in players get a results row.
	const results = ranking
		.map((p, i) => ({ player: p, rank: i + 1 }))
		.filter(({ player }) => !isGuestId(player.id))
		.map(({ player, rank }) => ({
			userId: Number(player.id),
			guessScore: player.guessScore,
			uploadScore: player.uploadScore,
			rank
		}));
	await persistMultiplayerResults({
		code,
		hostId: isGuestId(room.hostId) ? null : Number(room.hostId),
		gridSize: room.gridSize,
		maxReveal: room.maxReveal,
		imageCount: images.length,
		results
	}).catch((err) => console.error('[multiplayer] failed to persist results:', err));
}

// ── Connection changes ─────────────────────────────────────────────────────

// `left`: pressed "leave room" (gone for good) rather than lost the connection (maybe back soon).
async function markDisconnected(io: Server, code: string, playerId: string, left: boolean): Promise<void> {
	const player = await rooms.getPlayer(code, playerId);
	if (!player) return;
	await rooms.setPlayer(code, {
		...player,
		connected: false,
		disconnectedAt: left ? undefined : Date.now()
	});

	const room = await rooms.getRoom(code);
	if (!room) return;

	if (room.hostId === playerId) {
		const next = (await rooms.getAllPlayers(code)).find((p) => p.connected);
		if (next) {
			await rooms.updateRoom(code, { hostId: next.id });
			io.to(code).emit('room:hostChanged', { newHostId: next.id });
		}
	}

	io.to(code).emit('room:playerLeft', { playerId });

	if (room.status === 'playing') {
		const turn = await rooms.getTurn(code);
		if (turn?.playerId === playerId) {
			// Left for good: their turn ends now rather than making everyone wait out the clock.
			// Dropped: the turn waits up to the grace period for them to come back.
			if (left) await handleTurnTimeout(io, code);
			else await armTurnTimer(io, code, room, turn);
		}
	}
}

/** The player's last connection to the room went away (refresh, closed tab, network). */
export function handleDisconnect(io: Server, code: string, playerId: string): Promise<void> {
	return run(code, () => markDisconnected(io, code, playerId, false));
}

/**
 * A dropped player is back (caller holds the room lock and has marked them connected). If it
 * is still their turn, give them back the rest of it instead of the grace-period cut-off.
 */
export async function resumeAfterReconnect(io: Server, code: string, playerId: string): Promise<void> {
	const room = await rooms.getRoom(code);
	if (!room || room.status !== 'playing') return;
	const turn = await rooms.getTurn(code);
	if (turn?.playerId === playerId) await armTurnTimer(io, code, room, turn);
}

/**
 * "Leave room" button. In the lobby the player and their pictures are removed for good;
 * once the game runs they stay (their scores and pictures still count) but stop getting turns.
 */
export function leaveRoom(io: Server, code: string, playerId: string): Promise<void> {
	return run(code, async () => {
		const room = await rooms.getRoom(code);
		if (!room) return;
		if (room.status !== 'lobby') {
			await markDisconnected(io, code, playerId, true);
			return;
		}

		await rooms.removePlayer(code, playerId);
		const images = await rooms.getImages(code);
		for (const image of images.filter((i) => i.uploaderId === playerId)) {
			await rooms.removeImage(code, image.id);
		}
		const remaining = await rooms.getAllPlayers(code);
		if (remaining.length === 0) {
			await rooms.deleteRoom(code);
			return;
		}
		io.to(code).emit('room:playerRemoved', { playerId });
		io.to(code).emit('pool:counts', poolSummary(await rooms.getImages(code)));

		if (room.hostId === playerId) {
			const next = remaining.find((p) => p.connected) ?? remaining[0];
			await rooms.updateRoom(code, { hostId: next.id });
			io.to(code).emit('room:hostChanged', { newHostId: next.id });
		}
	});
}

// ── Snapshot for (re)joining ────────────────────────────────────────────────

/** Everything a client needs to draw the room from scratch, as `playerId` may see it. */
export async function snapshotFor(code: string, playerId: string) {
	const room = await rooms.getRoom(code);
	if (!room) return null;
	const playerList = await rooms.getAllPlayers(code);
	const players = playerMap(playerList);
	const images = await rooms.getImages(code);

	let current = null;
	if (room.status === 'playing' && room.currentImageId) {
		const image = images.find((i) => i.id === room.currentImageId);
		if (image) {
			const turn = await rooms.getTurn(code);
			const done = image.status === 'done';
			current = {
				image: publicImage(image, players),
				revealedTiles: room.globalRevealedTiles,
				revealedHints: image.hints
					.slice(0, room.revealedHintCount)
					.map((hint, i) => ({ id: i, hint, orderIndex: i })),
				turn: turn
					? {
							playerId: turn.playerId,
							startedAt: turn.startedAt,
							tileOpened: turn.tileOpened,
							guessAttempts: turn.guessAttempts
						}
					: null,
				revealedAnswer: done ? image.answer : null
			};
		}
	}

	return {
		room,
		players: playerList,
		poolCounts: poolCounts(images),
		poolMissing: poolMissing(images),
		myImages: images.filter((i) => i.uploaderId === playerId).map(ownImage),
		totalImages: images.length,
		current,
		rounds: room.status === 'finished' ? roundSummaries(images) : []
	};
}
