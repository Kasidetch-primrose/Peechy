import type { RoomConfig, TurnDuration } from './types.js';

export const GRID_SIZES = [3, 4, 5, 6] as const;
export const TURN_DURATIONS: readonly TurnDuration[] = [15, 30, 60];
export const MAX_IMAGES_PER_PLAYER_LIMIT = 10;

/**
 * Tiles that may be opened on a picture: the whole board. There is no separate reveal budget
 * any more — a picture only ends unsolved once every tile is open. Kept as a field so the
 * client's "เปิดแล้ว x/y ช่อง" and the stored results still have it.
 */
export function maxRevealFor(gridSize: number): number {
	return gridSize * gridSize;
}

export const DEFAULT_CONFIG: RoomConfig = {
	turnDurationSec: 30,
	gridSize: 5,
	maxReveal: maxRevealFor(5),
	maxImagesPerPlayer: 3
};

function int(value: unknown): number | null {
	return typeof value === 'number' && Number.isInteger(value) ? value : null;
}

/**
 * Applies a (partial) config from the client on top of `base`. Unknown or out-of-range values
 * are rejected rather than silently fixed. maxReveal is not settable: it always follows the grid
 * (a maxReveal sent by an older client is ignored).
 */
export function applyConfig(
	base: RoomConfig,
	input: unknown
): { config: RoomConfig } | { error: string } {
	const patch = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
	const config: RoomConfig = { ...base };

	if (patch.turnDurationSec !== undefined) {
		const value = int(patch.turnDurationSec);
		if (value === null || !TURN_DURATIONS.includes(value as TurnDuration)) {
			return { error: 'เวลาต่อตาไม่ถูกต้อง' };
		}
		config.turnDurationSec = value as TurnDuration;
	}

	if (patch.gridSize !== undefined) {
		const value = int(patch.gridSize);
		if (value === null || !(GRID_SIZES as readonly number[]).includes(value)) {
			return { error: 'ขนาดตารางไม่ถูกต้อง' };
		}
		config.gridSize = value;
	}
	config.maxReveal = maxRevealFor(config.gridSize);

	if (patch.maxImagesPerPlayer !== undefined) {
		const value = int(patch.maxImagesPerPlayer);
		if (value === null || value < 1 || value > MAX_IMAGES_PER_PLAYER_LIMIT) {
			return { error: `จำนวนรูปต่อคนต้องอยู่ระหว่าง 1 ถึง ${MAX_IMAGES_PER_PLAYER_LIMIT}` };
		}
		config.maxImagesPerPlayer = value;
	}

	return { config };
}
