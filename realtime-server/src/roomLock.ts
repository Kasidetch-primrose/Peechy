// One-at-a-time execution per room. Every handler that reads, then writes, a room's Redis
// state runs inside withRoomLock, so two events for the same room (a double-click on a tile,
// a correct guess landing as the turn timer fires) can never interleave.
//
// The server is a single process (game.ts already keeps timers in memory), so an in-memory
// promise chain is enough. Never call withRoomLock from inside a locked function for the same
// room: it would wait on itself.

const chains = new Map<string, Promise<void>>();

export function withRoomLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
	const previous = chains.get(key) ?? Promise.resolve();
	const run = previous.then(() => fn());
	const tail = run.then(
		() => undefined,
		() => undefined
	);
	chains.set(key, tail);
	void tail.then(() => {
		if (chains.get(key) === tail) chains.delete(key);
	});
	return run;
}
