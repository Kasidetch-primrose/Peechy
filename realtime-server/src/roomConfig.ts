import type { RoomConfig, TurnDuration } from './types.js';

export const GRID_SIZES = [3, 4, 5, 6] as const;
export const TURN_DURATIONS: readonly TurnDuration[] = [15, 30, 60];
export const MAX_IMAGES_PER_PLAYER_LIMIT = 10;

/** ~60% of the board: e.g. 15 of 25 tiles on 5×5. */
export function defaultMaxReveal(gridSize: number): number {
	return Math.round(gridSize * gridSize * 0.6);
}

export const DEFAULT_CONFIG: RoomConfig = {
	turnDurationSec: 30,
	gridSize: 5,
	maxReveal: defaultMaxReveal(5),
	maxImagesPerPlayer: 3
};

function int(value: unknown): number | null {
	return typeof value === 'number' && Number.isInteger(value) ? value : null;
}

/**
 * Applies a (partial) config from the client on top of `base`. Unknown or out-of-range values
 * are rejected rather than silently fixed, except maxReveal, which is clamped to the grid when
 * only the grid changed (a smaller grid must not keep a budget bigger than itself).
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
		if (value !== config.gridSize && patch.maxReveal === undefined) {
			config.maxReveal = defaultMaxReveal(value);
		}
		config.gridSize = value;
	}

	const total = config.gridSize * config.gridSize;
	if (patch.maxReveal !== undefined) {
		const value = int(patch.maxReveal);
		if (value === null || value < 1 || value > total - 1) {
			return { error: `จำนวนช่องที่เปิดได้ต้องอยู่ระหว่าง 1 ถึง ${total - 1}` };
		}
		config.maxReveal = value;
	}
	config.maxReveal = Math.min(config.maxReveal, total - 1);

	if (patch.maxImagesPerPlayer !== undefined) {
		const value = int(patch.maxImagesPerPlayer);
		if (value === null || value < 1 || value > MAX_IMAGES_PER_PLAYER_LIMIT) {
			return { error: `จำนวนรูปต่อคนต้องอยู่ระหว่าง 1 ถึง ${MAX_IMAGES_PER_PLAYER_LIMIT}` };
		}
		config.maxImagesPerPlayer = value;
	}

	return { config };
}
