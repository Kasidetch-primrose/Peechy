// Scores for pool mode. Every picture is worth a pot of 100 points: the solver takes the share
// of the picture that was still hidden, and the share that had to be opened goes to the
// picture's uploader, split by how many players were competing for it.

/** Guesser's score when solving with `revealed` of `totalTiles` tiles open (unchanged rule). */
export function computeGuessScore(revealed: number, totalTiles: number): number {
	if (totalTiles <= 0) return 0;
	return Math.round((1 - revealed / totalTiles) * 100);
}

/**
 * Uploader's score when someone solves their picture: round(100 × R/T ÷ G).
 * G = players who could compete for the picture. Sitting a picture out costs the uploader
 * about 100 × (1 − R/T) ÷ G of expected guess score, so an uploader only comes out ahead
 * when the picture was hard (R/T > ½) yet still solvable — uploading lots of easy pictures
 * does not pay. Unsolved pictures score 0 (call with solved = false).
 */
export function computeUploaderScore(
	solved: boolean,
	revealed: number,
	totalTiles: number,
	eligibleCount: number
): number {
	if (!solved || totalTiles <= 0) return 0;
	return Math.round((100 * revealed) / totalTiles / Math.max(1, eligibleCount));
}

/** Cost of opening one hint, taken from the player who opens it. */
export function hintPenalty(totalTiles: number): number {
	return Math.round(100 / totalTiles);
}
