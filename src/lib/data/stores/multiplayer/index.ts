import { writable, get } from 'svelte/store';
import MultiplayerService from '$lib/data/services/multiplayer';
import { authFetch } from '$lib/data/stores/authUser';
import type {
	IMultiplayerPlayer,
	IMultiplayerRoom,
	IMyPoolImage,
	IPoolImagePatch,
	IPublicImage,
	IGuessBubble,
	IRevealedHint,
	IRoomConfig,
	IRoomSnapshot,
	IRoundOutcome,
	IRoundSummary,
	IScoreMap,
	TurnDuration
} from '$lib/data/interface/multiplayer';

interface MultiplayerState {
	connecting: boolean;
	error: string;

	room: IMultiplayerRoom | null;
	players: IMultiplayerPlayer[];
	selfId: string;

	// The picture pool. Others' pictures are never sent here — only how many each player has.
	poolCounts: Record<string, number>;
	poolMissing: Record<string, number>; // per player: pictures with no answer yet (count only)
	myImages: IMyPoolImage[];
	totalImages: number;

	currentImage: IPublicImage | null;
	revealedTiles: number[];

	currentTurnPlayerId: string | null;
	turnDurationSec: TurnDuration;
	turnStartedAt: number | null;
	// The player whose turn it is already opened their one tile for this turn (only guesses left).
	turnTileOpened: boolean;
	// Guesses the current turn's player has made this turn (out of MAX_GUESSES_PER_TURN).
	turnGuessAttempts: number;
	// Set when this turn follows straight on from the same player's previous one (no break):
	// why that one ended, so the page can say so.
	turnAgain: 'timeout' | 'done' | null;

	bubbles: IGuessBubble[]; // recent guesses, auto-expire from UI after a few seconds
	revealedHints: IRevealedHint[]; // hints opened so far for the current image, shared by everyone
	revealedAnswer: string | null; // shown briefly when an image round ends
	lastRound: IRoundOutcome | null; // who scored what on the picture that just ended

	// Between-round break state: 'answer' shows the full solved image,
	// 'prepare' is the short countdown before the next player's turn.
	roundPhase: 'none' | 'answer' | 'prepare';
	roundBreakSec: number;
	roundBreakStartedAt: number | null;
	nextPlayerId: string | null;

	finished: boolean;
	winnerId: string | null;
	rounds: IRoundSummary[];
}

const initial: MultiplayerState = {
	connecting: false,
	error: '',
	room: null,
	players: [],
	selfId: '',
	poolCounts: {},
	poolMissing: {},
	myImages: [],
	totalImages: 0,
	currentImage: null,
	revealedTiles: [],
	currentTurnPlayerId: null,
	turnDurationSec: 30,
	turnStartedAt: null,
	turnTileOpened: false,
	turnGuessAttempts: 0,
	turnAgain: null,
	bubbles: [],
	revealedHints: [],
	revealedAnswer: null,
	lastRound: null,
	roundPhase: 'none',
	roundBreakSec: 0,
	roundBreakStartedAt: null,
	nextPlayerId: null,
	finished: false,
	winnerId: null,
	rounds: []
};

/** Guesses allowed per turn (matches the realtime server's turn rule). */
export const MAX_GUESSES_PER_TURN = 2;

export const multiplayerStore = writable<MultiplayerState>({ ...initial });

export function resetMultiplayerStore() {
	multiplayerStore.set({ ...initial });
}

function setError(message: string) {
	multiplayerStore.update((s) => ({ ...s, error: message }));
}

function applyScores(players: IMultiplayerPlayer[], scores: IScoreMap): IMultiplayerPlayer[] {
	return players.map((p) =>
		scores[p.id] ? { ...p, guessScore: scores[p.id].guess, uploadScore: scores[p.id].upload } : p
	);
}

function applySnapshot(snapshot: IRoomSnapshot, selfId: string | undefined) {
	const { room, current } = snapshot;
	multiplayerStore.update((s) => ({
		...s,
		selfId: selfId ?? s.selfId,
		room,
		players: snapshot.players,
		poolCounts: snapshot.poolCounts,
		poolMissing: snapshot.poolMissing ?? {},
		myImages: snapshot.myImages,
		totalImages: snapshot.totalImages,
		turnDurationSec: room.turnDurationSec,
		currentImage: current?.image ?? null,
		revealedTiles: current?.revealedTiles ?? [],
		revealedHints: current?.revealedHints ?? [],
		currentTurnPlayerId: current?.turn?.playerId ?? null,
		turnStartedAt: current?.turn?.startedAt ?? null,
		turnTileOpened: current?.turn?.tileOpened ?? false,
		turnGuessAttempts: current?.turn?.guessAttempts ?? 0,
		revealedAnswer: current?.revealedAnswer ?? null,
		roundPhase: current?.revealedAnswer ? 'answer' : 'none',
		roundBreakStartedAt: null,
		finished: room.status === 'finished',
		rounds: snapshot.rounds
	}));
}

// ── Connection & lobby ──────────────────────────────────────────────────────

export function connect(playerId: string, playerName: string) {
	multiplayerStore.update((s) => ({ ...s, selfId: s.selfId || playerId }));
	const socket = MultiplayerService.connect(playerId, playerName);
	_bindEvents();
	return socket;
}

export async function createRoom(config: IRoomConfig) {
	multiplayerStore.update((s) => ({ ...s, connecting: true, error: '' }));
	const res = await MultiplayerService.createRoom(config);
	multiplayerStore.update((s) => ({ ...s, connecting: false, selfId: res.selfId ?? s.selfId }));
	if (!res.ok) {
		setError(res.message ?? 'สร้างห้องไม่สำเร็จ');
		return null;
	}
	return res.code ?? null;
}

export async function joinRoom(code: string) {
	multiplayerStore.update((s) => ({ ...s, connecting: true, error: '' }));
	const res = await MultiplayerService.joinRoom(code);
	multiplayerStore.update((s) => ({ ...s, connecting: false }));
	if (!res.ok || !res.snapshot) {
		setError(res.message ?? 'เข้าร่วมห้องไม่สำเร็จ');
		return false;
	}
	applySnapshot(res.snapshot, res.selfId);
	return true;
}

export async function updateConfig(config: Partial<IRoomConfig>) {
	const { room } = get(multiplayerStore);
	if (!room) return false;
	const res = await MultiplayerService.updateConfig(room.code, config);
	if (!res.ok) setError(res.message ?? 'ตั้งค่าไม่สำเร็จ');
	return res.ok;
}

export function startGame(code: string) {
	multiplayerStore.update((s) => ({ ...s, error: '' }));
	MultiplayerService.startGame(code);
}

/** "พร้อม" / "ยกเลิกพร้อม" (non-host players). Throws a Thai message on failure. */
export async function setReady(ready: boolean) {
	const { room } = get(multiplayerStore);
	if (!room) throw new Error('ไม่ได้อยู่ในห้อง');
	const res = await MultiplayerService.setReady(room.code, ready);
	if (!res.ok) throw new Error(res.message ?? 'เปลี่ยนสถานะไม่สำเร็จ');
}

export function leaveRoom() {
	const { room } = get(multiplayerStore);
	if (room) MultiplayerService.leaveRoom(room.code);
	resetMultiplayerStore();
}

// ── Picture pool ────────────────────────────────────────────────────────────

const ALLOWED_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const MAX_BYTES = 5 * 1024 * 1024; // matches $lib/server/upload.ts

/**
 * A picture's URL: a new file is uploaded to storage through the app (the file never travels
 * over the socket; a logged-in user's upload also lands in their picture library), a string
 * is already the URL of a picture in their library. Throws a Thai message on failure.
 */
export async function resolveImageSource(source: File | string): Promise<string> {
	if (typeof source === 'string') return source;
	if (!ALLOWED_TYPES.includes(source.type)) throw new Error('รองรับเฉพาะไฟล์ PNG, JPEG, WebP หรือ GIF');
	if (source.size > MAX_BYTES) throw new Error('ไฟล์ใหญ่เกินไป (สูงสุด 5 MB)');
	const body = new FormData();
	body.append('file', source);
	body.append('purpose', 'reveal');
	const upload = await authFetch('/api/upload-image', { method: 'POST', body });
	const data: { status: string; url?: string; error?: string } = await upload.json();
	if (data.status !== 'success' || !data.url) throw new Error(data.error ?? 'อัปโหลดรูปไม่สำเร็จ');
	return data.url;
}

/**
 * Puts a picture straight into the room's pool — the answer can come later (the player must
 * fill it in before pressing "พร้อม"). Throws a Thai message on failure.
 */
export async function addPoolImage(source: File | string, answer = '', hints: string[] = []): Promise<void> {
	const { room } = get(multiplayerStore);
	if (!room) throw new Error('ไม่ได้อยู่ในห้อง');
	const url = await resolveImageSource(source);
	const res = await MultiplayerService.addPoolImage(room.code, { url, answer, hints });
	if (!res.ok) throw new Error(res.message ?? 'เพิ่มรูปไม่สำเร็จ');
}

/** Changes the picture, the answer or the hints of one of my pictures (only the parts given). */
export async function updatePoolImage(imageId: string, patch: IPoolImagePatch) {
	const { room } = get(multiplayerStore);
	if (!room) throw new Error('ไม่ได้อยู่ในห้อง');
	const res = await MultiplayerService.updatePoolImage(room.code, imageId, patch);
	if (!res.ok) throw new Error(res.message ?? 'แก้ไขรูปไม่สำเร็จ');
}

export async function removePoolImage(imageId: string) {
	const { room } = get(multiplayerStore);
	if (!room) throw new Error('ไม่ได้อยู่ในห้อง');
	const res = await MultiplayerService.removePoolImage(room.code, imageId);
	if (!res.ok) throw new Error(res.message ?? 'ลบรูปไม่สำเร็จ');
}

// ── In-game actions ──────────────────────────────────────────────────────────

export function revealTile(tileIndex: number) {
	const { room } = get(multiplayerStore);
	if (!room) return;
	MultiplayerService.revealTile(room.code, tileIndex);
}

export function submitGuess(guess: string) {
	const { room } = get(multiplayerStore);
	if (!room) return;
	MultiplayerService.submitGuess(room.code, guess);
}

export function useHint() {
	const { room } = get(multiplayerStore);
	if (!room) return;
	MultiplayerService.useHint(room.code);
}

// ── Server event wiring ───────────────────────────────────────────────────────

let bound = false;

function _bindEvents() {
	if (bound) return;
	bound = true;
	const socket = MultiplayerService.getSocket();

	// A reconnected socket gets a new id and is in no Socket.IO room: rejoin the room we were
	// in (the server lets existing players back in mid-game) and redraw from its snapshot.
	let hasConnected = socket.connected;
	socket.on('connect', () => {
		if (!hasConnected) {
			hasConnected = true;
			return;
		}
		const { room } = get(multiplayerStore);
		if (room && room.status !== 'finished') void joinRoom(room.code);
	});

	socket.on('connect_error', (err: Error) => {
		if (err.message === 'unauthorized') setError('ยืนยันตัวตนไม่สำเร็จ ลองรีเฟรชหน้า');
	});

	socket.on('room:playerJoined', ({ player }: { player: IMultiplayerPlayer }) => {
		multiplayerStore.update((s) => {
			const exists = s.players.some((p) => p.id === player.id);
			return {
				...s,
				players: exists
					? s.players.map((p) => (p.id === player.id ? player : p))
					: [...s.players, player]
			};
		});
	});

	socket.on('room:playerLeft', ({ playerId }: { playerId: string }) => {
		multiplayerStore.update((s) => ({
			...s,
			players: s.players.map((p) => (p.id === playerId ? { ...p, connected: false } : p))
		}));
	});

	socket.on('room:playerRemoved', ({ playerId }: { playerId: string }) => {
		multiplayerStore.update((s) => ({ ...s, players: s.players.filter((p) => p.id !== playerId) }));
	});

	socket.on('room:hostChanged', ({ newHostId }: { newHostId: string }) => {
		multiplayerStore.update((s) => (s.room ? { ...s, room: { ...s.room, hostId: newHostId } } : s));
	});

	socket.on('room:configChanged', ({ config }: { config: IRoomConfig }) => {
		multiplayerStore.update((s) => ({
			...s,
			room: s.room ? { ...s.room, ...config } : s.room,
			turnDurationSec: config.turnDurationSec
		}));
	});

	socket.on(
		'pool:counts',
		({ counts, missing }: { counts: Record<string, number>; missing?: Record<string, number> }) => {
			multiplayerStore.update((s) => ({ ...s, poolCounts: counts, poolMissing: missing ?? {} }));
		}
	);

	socket.on('room:playerReady', ({ playerId, ready }: { playerId: string; ready: boolean }) => {
		multiplayerStore.update((s) => ({
			...s,
			players: s.players.map((p) => (p.id === playerId ? { ...p, ready } : p))
		}));
	});

	socket.on('pool:mine', ({ code, images }: { code: string; images: IMyPoolImage[] }) => {
		multiplayerStore.update((s) => (s.room?.code === code ? { ...s, myImages: images } : s));
	});

	socket.on('game:started', ({ totalImages }: { queueOrder: string[]; totalImages: number }) => {
		multiplayerStore.update((s) => ({
			...s,
			error: '',
			totalImages,
			room: s.room ? { ...s.room, status: 'playing' } : s.room
		}));
	});

	socket.on(
		'turn:started',
		({
			playerId,
			turnDurationSec,
			startedAt,
			again
		}: {
			playerId: string;
			turnDurationSec: TurnDuration;
			startedAt: number;
			again?: 'timeout' | 'done';
		}) => {
			multiplayerStore.update((s) => ({
				...s,
				currentTurnPlayerId: playerId,
				turnDurationSec,
				turnStartedAt: startedAt,
				turnTileOpened: false,
				turnGuessAttempts: 0,
				turnAgain: again ?? null,
				revealedAnswer: null,
				roundPhase: 'none',
				roundBreakStartedAt: null,
				nextPlayerId: null
			}));
		}
	);

	const addTile = ({ tileIndex, revealedBy }: { tileIndex: number; revealedBy?: string }) => {
		multiplayerStore.update((s) => ({
			...s,
			revealedTiles: s.revealedTiles.includes(tileIndex) ? s.revealedTiles : [...s.revealedTiles, tileIndex],
			turnTileOpened: s.turnTileOpened || (!!revealedBy && revealedBy === s.currentTurnPlayerId)
		}));
	};
	socket.on('tile:revealed', addTile);
	socket.on('turn:forceReveal', addTile);

	socket.on(
		'guess:result',
		({
			playerId,
			guessText,
			result
		}: {
			playerId: string;
			guessText: string;
			result: IGuessBubble['result'];
		}) => {
			const bubble: IGuessBubble = { playerId, result, guessText };
			multiplayerStore.update((s) => ({
				...s,
				bubbles: [...s.bubbles, bubble],
				turnGuessAttempts:
					playerId === s.currentTurnPlayerId ? s.turnGuessAttempts + 1 : s.turnGuessAttempts
			}));
			// Fade the bubble out of the UI after 3s.
			setTimeout(() => {
				multiplayerStore.update((s) => ({ ...s, bubbles: s.bubbles.filter((b) => b !== bubble) }));
			}, 3000);
		}
	);

	socket.on(
		'turn:hintUsed',
		({
			hintId,
			hint,
			orderIndex,
			scores
		}: {
			playerId: string;
			hintId: number;
			hint: string;
			orderIndex: number;
			penalty: number;
			scores: IScoreMap;
		}) => {
			multiplayerStore.update((s) => ({
				...s,
				revealedHints: [...s.revealedHints, { id: hintId, hint, orderIndex }],
				players: applyScores(s.players, scores)
			}));
		}
	);

	socket.on(
		'round:revealAnswer',
		(payload: IRoundOutcome & { answer: string; imageUrl: string; scores: IScoreMap; revealSec: number }) => {
			multiplayerStore.update((s) => ({
				...s,
				revealedAnswer: payload.answer,
				lastRound: {
					solverId: payload.solverId,
					guessScore: payload.guessScore,
					uploaderId: payload.uploaderId,
					uploaderScore: payload.uploaderScore,
					revealed: payload.revealed
				},
				currentTurnPlayerId: null,
				turnStartedAt: null,
				roundPhase: 'answer',
				roundBreakSec: payload.revealSec,
				roundBreakStartedAt: Date.now(),
				bubbles: [],
				players: applyScores(s.players, payload.scores)
			}));
		}
	);

	socket.on(
		'round:prepare',
		({ nextPlayerId, breakSec }: { nextPlayerId: string | null; breakSec: number }) => {
			multiplayerStore.update((s) => ({
				...s,
				currentTurnPlayerId: null,
				turnStartedAt: null,
				roundPhase: 'prepare',
				roundBreakSec: breakSec,
				roundBreakStartedAt: Date.now(),
				nextPlayerId
			}));
		}
	);

	socket.on(
		'image:advanced',
		({
			roundNumber,
			totalImages,
			image,
			scores
		}: {
			roundNumber: number;
			totalImages: number;
			image: IPublicImage;
			scores: IScoreMap;
		}) => {
			multiplayerStore.update((s) => ({
				...s,
				currentImage: image,
				totalImages,
				revealedTiles: [],
				revealedHints: [],
				revealedAnswer: null,
				lastRound: null,
				players: applyScores(s.players, scores),
				room: s.room
					? {
							...s.room,
							roundNumber,
							currentImageId: image.id,
							currentUploaderId: image.uploaderId
						}
					: s.room
			}));
		}
	);

	socket.on(
		'game:finished',
		({
			finalScores,
			winnerId,
			rounds
		}: {
			finalScores: IScoreMap;
			winnerId: string | null;
			rounds: IRoundSummary[];
		}) => {
			multiplayerStore.update((s) => ({
				...s,
				finished: true,
				winnerId,
				rounds,
				players: applyScores(s.players, finalScores),
				roundPhase: 'none',
				roundBreakStartedAt: null,
				room: s.room ? { ...s.room, status: 'finished' } : s.room
			}));
		}
	);

	socket.on('room:error', ({ message }: { message: string }) => setError(message));
}
