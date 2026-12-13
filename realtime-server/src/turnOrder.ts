// Round robin over the queue fixed at game start, skipping anyone who may not play right now
// (the current picture's uploader, players who left or dropped). The queue never restarts:
// a new picture just continues from whoever played last.

/**
 * Index of the next player after `fromIndex` (exclusive) who passes `isEligible`, wrapping
 * around and ending back on `fromIndex` itself. `fromIndex` = -1 starts at the top.
 * Returns null when nobody in the queue may play — never loops forever.
 */
export function nextEligibleIndex(
	queue: readonly string[],
	fromIndex: number,
	isEligible: (playerId: string) => boolean
): number | null {
	const n = queue.length;
	if (n === 0) return null;
	if (fromIndex < 0 || fromIndex >= n) {
		for (let i = 0; i < n; i++) if (isEligible(queue[i])) return i;
		return null;
	}
	for (let step = 1; step <= n; step++) {
		const i = (fromIndex + step) % n;
		if (isEligible(queue[i])) return i;
	}
	return null;
}
