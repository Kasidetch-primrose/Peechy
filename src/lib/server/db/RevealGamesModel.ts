import { pgTable, integer, varchar, timestamp, foreignKey, check } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { games } from './GamesModel';

// 1:1 extension of `games` for type = 'reveal' (the tile-reveal guessing game).
// game_type is always 'reveal'; with the composite FK it guarantees the game row is a reveal game.
export const revealGames = pgTable(
	'reveal_games',
	{
		gameId: integer('game_id').primaryKey(),
		gameType: varchar('game_type', { length: 32 }).default('reveal').notNull(),
		difficulty: varchar('difficulty', { length: 50 }),
		createdAt: timestamp('created_at').defaultNow().notNull()
	},
	(t) => [
		foreignKey({
			columns: [t.gameId, t.gameType],
			foreignColumns: [games.id, games.type],
			name: 'reveal_games_game_fk'
		}),
		check('reveal_games_type_check', sql`game_type = 'reveal'`)
	]
);
