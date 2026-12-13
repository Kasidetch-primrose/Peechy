// Shapes the realtime server (realtime-server/src) sends for the guess game's pool mode.

export type RoomStatus = 'lobby' | 'playing' | 'finished';
export type TurnDuration = 15 | 30 | 60;
export type GuessOutcome = 'wrong' | 'close' | 'correct';

export interface IRoomConfig {
	turnDurationSec: TurnDuration;
	gridSize: number; // n → n×n tiles, same for every picture in the room
	maxReveal: number; // always gridSize²: a picture ends unsolved once every tile is open
	maxImagesPerPlayer: number;
}

export interface IMultiplayerPlayer {
	id: string;
	name: string;
	guessScore: number;
	uploadScore: number;
	connected: boolean;
	joinedAt: number;
	/** Lobby: has confirmed their pictures and answers ("พร้อม"). */
	ready?: boolean;
}

export interface IMultiplayerRoom extends IRoomConfig {
	code: string;
	hostId: string;
	status: RoomStatus;
	roundNumber: number;
	currentImageId: string;
	currentUploaderId: string;
	currentTurnPlayerIndex: number;
	globalRevealedTiles: number[];
	revealedHintCount: number;
	createdAt: number;
}

/** The picture being played, as every player sees it (no answer). */
export interface IPublicImage {
	id: string;
	imageUrl: string;
	hintCount: number;
	uploaderId: string;
	uploaderName: string;
}

/** One of my own pictures in the pool (only I receive these). `answer` is '' until I type one. */
export interface IMyPoolImage {
	id: string;
	url: string;
	answer: string;
	hints: string[];
}

export interface IPoolImageInput {
	url: string;
	answer: string;
	hints: string[];
}

/** A change to one of my pictures; only the parts given are changed. */
export type IPoolImagePatch = Partial<IPoolImageInput>;

export interface IRevealedHint {
	id: number;
	hint: string;
	orderIndex: number;
}

export interface IGuessBubble {
	playerId: string;
	guessText?: string;
	result: GuessOutcome;
}

export type IScoreMap = Record<string, { guess: number; upload: number }>;

/** How the last picture ended, shown during the answer break. */
export interface IRoundOutcome {
	solverId: string | null;
	guessScore: number;
	uploaderId: string;
	uploaderScore: number;
	revealed: number;
}

export interface IRoundSummary {
	round: number;
	imageId: string;
	imageUrl: string;
	answer: string;
	uploaderId: string;
	solverId: string | null;
	revealed: number;
	guessScore: number;
	uploaderScore: number;
}

/** Everything needed to draw a room from scratch (join / rejoin after refresh). */
export interface IRoomSnapshot {
	room: IMultiplayerRoom;
	players: IMultiplayerPlayer[];
	poolCounts: Record<string, number>;
	/** Per player: how many of their pictures still have no answer. */
	poolMissing: Record<string, number>;
	myImages: IMyPoolImage[];
	totalImages: number;
	current: {
		image: IPublicImage;
		revealedTiles: number[];
		revealedHints: IRevealedHint[];
		turn: { playerId: string; startedAt: number; tileOpened?: boolean; guessAttempts?: number } | null;
		revealedAnswer: string | null;
	} | null;
	rounds: IRoundSummary[];
}

export function totalScore(player: Pick<IMultiplayerPlayer, 'guessScore' | 'uploadScore'>): number {
	return player.guessScore + player.uploadScore;
}
