export type RoomStatus = 'lobby' | 'playing' | 'finished';

export type TurnDuration = 15 | 30 | 60;

// Room-wide rules, set by the host. Every picture in the room uses the same grid and
// reveal budget, so scores are comparable across pictures.
export interface RoomConfig {
	turnDurationSec: TurnDuration;
	gridSize: number; // n → n×n tiles
	maxReveal: number; // always gridSize² (see maxRevealFor): a picture ends unsolved once every tile is open
	maxImagesPerPlayer: number;
}

export interface RoomState extends RoomConfig {
	code: string;
	hostId: string;
	status: RoomStatus;
	// Image rounds started so far (1-based once the game runs).
	roundNumber: number;
	// The picture being played and who uploaded it ('' when none).
	currentImageId: string;
	currentUploaderId: string;
	// Players who could compete for the current picture when its round began (G in the
	// uploader score formula, see scoring.ts).
	roundEligibleCount: number;
	// Index in the queue of the player whose turn is running or ran last; -1 before the first
	// turn. The queue keeps going round across pictures instead of restarting.
	currentTurnPlayerIndex: number;
	globalRevealedTiles: number[];
	// Hints opened so far on the current picture (always the first N, in order). Shared:
	// once open, every player sees it for the rest of the picture.
	revealedHintCount: number;
	createdAt: number;
}

export interface Player {
	id: string;
	name: string;
	guessScore: number;
	uploadScore: number;
	connected: boolean;
	joinedAt: number;
	// Lobby only: the player has confirmed their pictures and answers ("พร้อม"). Cleared
	// whenever they change their pictures. The host doesn't need it — starting is their say.
	ready?: boolean;
	// When the player's connection dropped (refresh, flaky network). For a short grace period
	// after that they still count as playing, so a refresh doesn't cost them their turn — or,
	// in a 2-player game, end the picture. Unset while connected and after "leave room".
	disconnectedAt?: number;
}

export interface TurnState {
	playerId: string;
	startedAt: number;
	tileOpened: boolean;
	guessAttempts: 0 | 1 | 2;
}

export type PoolImageStatus = 'pending' | 'playing' | 'done';

export interface RoundResult {
	round: number; // which image round of the game this picture was
	solverId: string | null;
	revealed: number;
	guessScore: number;
	uploaderScore: number;
}

// A picture a player put into the room's pool. Lives in Redis only, server side: the answer
// and hints never reach other players before the picture's round ends. A picture goes in as
// soon as it is picked, so `answer` is '' until its uploader types one; the game cannot
// start while a connected player's picture still has none.
export interface PoolImage {
	id: string;
	uploaderId: string;
	url: string;
	answer: string;
	hints: string[];
	status: PoolImageStatus;
	createdAt: number;
	result?: RoundResult;
}

export type GuessOutcome = 'wrong' | 'close' | 'correct';

// ── Draw Together ─────────────────────────────────────────────────────────

export interface DrawPlayer {
	id: string;
	name: string;
	connected: boolean;
	joinedAt: number;
}

export const DRAW_RATIOS = ['4:3', '16:9', '1:1', '3:4'] as const;
export type DrawRatio = (typeof DRAW_RATIOS)[number];

export interface DrawRoomState {
	code: string;
	hostId: string;
	ratio: DrawRatio;
	createdAt: number;
}

// A shared "trace" image layer under the drawing. x/y are the top-left corner
// and width is the image width, all as fractions (0..1) of the paper's
// width/height so it lands in the same place on every screen. Height is derived
// from `aspect` (natural width / height), so the image can never be distorted.
// (Visibility is per-player and never stored here.)
// How much of the original picture is cut off each side, as fractions (0..1) of the
// picture's own width (left/right) or height (top/bottom). At least 5% always stays.
export interface DrawCrop {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

export interface DrawReference {
	id: string;
	url: string;
	name: string;
	x: number;
	y: number;
	width: number;
	aspect: number; // the ORIGINAL picture's width / height (before cropping)
	// x/y/width (and the height that follows from them) describe the visible, cropped box.
	crop: DrawCrop;
	// Degrees, clockwise, in (-180, 180], about the image's centre. x/y/width
	// describe the UNrotated box; rotation is applied on top of it.
	rotation: number;
	opacity: number;
	locked: boolean; // static/trace mode: nobody can move, resize, rotate or delete it
	// Who uploaded it. Only the owner can flip `isPublic`. '' = an image from before
	// ownership existed (public, and anyone may change its visibility).
	ownerId: string;
	ownerName: string;
	// false (the default for a new upload): only the owner is ever sent this layer.
	// true: everyone in the room sees it and can adjust it.
	isPublic: boolean;
}

export interface Point {
	x: number;
	y: number;
}

export interface Stroke {
	id: string;
	playerId: string;
	color: string;
	width: number;
	erase?: boolean;
	fill?: boolean;
	points: Point[];
	// Position in the room's order, assigned by the server when the stroke arrives. Fills and
	// erasers depend on what was drawn before them, so every client must replay in THIS order.
	seq?: number;
}
