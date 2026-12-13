import postgres from 'postgres';

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) throw new Error('DATABASE_URL is not set');

const sql = postgres(DATABASE_URL);

// One row per finished pool-mode game, plus one per logged-in player (guests are not stored).
// Needs migration 0012 (scripts/migrate-0012-multiplayer-pool.mjs).
export async function persistMultiplayerResults(params: {
	code: string;
	hostId: number | null;
	gridSize: number;
	maxReveal: number;
	imageCount: number;
	results: { userId: number; guessScore: number; uploadScore: number; rank: number }[];
}): Promise<void> {
	await sql.begin(async (tx) => {
		const [room] = await tx<{ id: number }[]>`
			insert into multiplayer_rooms (code, game_id, host_id, mode, grid_size, max_reveal, image_count, finished_at)
			values (${params.code}, null, ${params.hostId}, 'pool', ${params.gridSize}, ${params.maxReveal},
				${params.imageCount}, now())
			returning id
		`;
		for (const entry of params.results) {
			await tx`
				insert into multiplayer_results (room_id, user_id, score, guess_score, upload_score, rank)
				values (${room.id}, ${entry.userId}, ${entry.guessScore + entry.uploadScore},
					${entry.guessScore}, ${entry.uploadScore}, ${entry.rank})
			`;
		}
	});
}
