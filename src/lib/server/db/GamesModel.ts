import { pgTable, integer, text, varchar, boolean, real, uuid, foreignKey, unique, check } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { baseColumns } from './base';
import { users } from './UserModel';
import { media } from './MediaModel';

export type GameType = 'reveal' | 'quiz';

// Core row shared by every game type. Type-specific data lives in a 1:1 extension table
// keyed by game_id (reveal_games for 'reveal'), enforced by the (id, type) composite FK.
export const games = pgTable(
	'games',
	{
		...baseColumns,
		type: varchar('type', { length: 32 }).default('reveal').notNull().$type<GameType>(),
		name: varchar('name', { length: 255 }).notNull(),
		description: text('description'),
		creatorId: integer('creator_id'),
		creatorToken: text('creator_token'),
		// LEGACY: the source of truth is reveal_games.difficulty. Still written (and synced to
		// reveal_games by the games_sync_reveal_games trigger) until the contract phase drops it.
		difficulty: varchar('difficulty', { length: 50 }),
		isPublic: boolean('is_public').default(true),
		likes: integer('likes').default(0),
		playCount: integer('play_count').default(0),
		thumbnailUrl: text('thumbnail_url'),
		thumbnailMediaId: uuid('thumbnail_media_id'),
		thumbnailPositionX: real('thumbnail_position_x').default(50),
		thumbnailPositionY: real('thumbnail_position_y').default(50)
	},
	(t) => [
		foreignKey({ columns: [t.creatorId], foreignColumns: [users.id], name: 'games_creator_id_users_id_fk' }),
		foreignKey({ columns: [t.thumbnailMediaId], foreignColumns: [media.id], name: 'games_thumbnail_media_id_fkey' }),
		// The DB constraint is UNIQUE (id, type); drizzle-kit introspects it as (type, id), so it is
		// declared in that order to keep `drizzle-kit push` from seeing a difference.
		unique('games_id_type_uq').on(t.type, t.id),
		check('games_type_check', sql`type IN ('reveal', 'quiz')`)
	]
);
