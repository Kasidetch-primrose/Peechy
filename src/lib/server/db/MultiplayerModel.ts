import { pgTable, integer, varchar, timestamp } from 'drizzle-orm/pg-core';
import { baseColumns } from './base';
import { users } from './UserModel';
import { games } from './GamesModel';

// Finished multiplayer games, written by realtime-server (src/db.ts) — the app only reads.
// mode 'pool' (migration 0012): players' own uploaded pictures, no game_id, and the host may
// be a guest (host_id null). Rows from before 0012 are mode 'game' with a game_id.
export const multiplayerRooms = pgTable('multiplayer_rooms', {
	...baseColumns,
	code: varchar('code', { length: 5 }).notNull(),
	gameId: integer('game_id').references(() => games.id),
	hostId: integer('host_id').references(() => users.id),
	mode: varchar('mode', { length: 16 }).default('game').notNull().$type<'game' | 'pool'>(),
	gridSize: integer('grid_size'),
	maxReveal: integer('max_reveal'),
	imageCount: integer('image_count'),
	finishedAt: timestamp('finished_at')
});

// One row per logged-in player. score = guessScore + uploadScore; rank counts guests too.
export const multiplayerResults = pgTable('multiplayer_results', {
	...baseColumns,
	roomId: integer('room_id')
		.notNull()
		.references(() => multiplayerRooms.id),
	userId: integer('user_id')
		.notNull()
		.references(() => users.id),
	score: integer('score').default(0).notNull(),
	guessScore: integer('guess_score').default(0).notNull(),
	uploadScore: integer('upload_score').default(0).notNull(),
	rank: integer('rank')
});
