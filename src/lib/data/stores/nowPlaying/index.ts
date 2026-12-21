/**
 * Global single-playback coordinator: starting any audio clip or YouTube embed
 * stops whichever one was previously playing (rule 12 of docs/quiz-audio-spec.md).
 */
let currentId: string | null = null;
let stopCurrent: (() => void) | null = null;

export function claimNowPlaying(id: string, stop: () => void) {
	if (currentId && currentId !== id && stopCurrent) {
		const prev = stopCurrent;
		currentId = null;
		stopCurrent = null;
		prev();
	}
	currentId = id;
	stopCurrent = stop;
}

export function releaseNowPlaying(id: string) {
	if (currentId === id) {
		currentId = null;
		stopCurrent = null;
	}
}

export function stopAllMedia() {
	if (stopCurrent) {
		const prev = stopCurrent;
		currentId = null;
		stopCurrent = null;
		prev();
	}
}
