import { pgTable, pgView, integer, text, varchar, uuid, timestamp, index, foreignKey, check } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { baseColumns } from './base';
import { games } from './GamesModel';
import { media } from './MediaModel';

// One picture (round) of a reveal game. Was the `images` table before migration 0011;
// `images` and `image_hints` still exist as compatibility VIEWS for realtime-server.
export const revealImages = pgTable(
	'reveal_images',
	{
		...baseColumns,
		gameId: integer('game_id').notNull(),
		name: varchar('name', { length: 255 }),
		imageUrl: text('image_url').notNull(),
		mediaId: uuid('media_id'),
		thumbnailUrl: text('thumbnail_url'),
		fit: varchar('fit', { length: 8 }).default('contain').notNull().$type<'contain' | 'cover'>(),
		answer: varchar('answer', { length: 255 }).notNull(),
		hint: text('hint'),
		gridSize: integer('grid_size').notNull(), // e.g. 5 → 5×5 grid
		orderIndex: integer('order_index').notNull(),
		timeLimit: integer('time_limit'), // seconds, null = no limit
		maxReveal: integer('max_reveal') // max tiles before forced reveal, null = no limit
	},
	(t) => [
		foreignKey({ columns: [t.gameId], foreignColumns: [games.id], name: 'reveal_images_game_id_games_id_fk' }),
		foreignKey({ columns: [t.mediaId], foreignColumns: [media.id], name: 'reveal_images_media_id_fkey' }),
		index('reveal_images_media_idx').on(t.mediaId),
		check('reveal_images_fit_check', sql`fit IN ('contain', 'cover')`)
	]
);

export const revealImageHints = pgTable(
	'reveal_image_hints',
	{
		...baseColumns,
		imageId: integer('image_id').notNull(),
		hint: text('hint').notNull(),
		orderIndex: integer('order_index').notNull().default(0)
	},
	(t) => [
		foreignKey({
			columns: [t.imageId],
			foreignColumns: [revealImages.id],
			name: 'reveal_image_hints_image_id_reveal_images_id_fk'
		})
	]
);

// TRANSITIONAL compatibility views (old names, old columns) created by migration 0011 for
// realtime-server, which still queries `images` with raw SQL. The app must not use them.
// `.existing()` tells drizzle-kit they are managed outside Drizzle, so `push` leaves them alone.
// Drop them (and these declarations) once realtime-server reads reveal_images.
export const legacyImagesView = pgView('images', {
	id: integer('id'),
	createdAt: timestamp('created_at'),
	deletedAt: timestamp('deleted_at'),
	gameId: integer('game_id'),
	name: varchar('name', { length: 255 }),
	imageUrl: text('image_url'),
	thumbnailUrl: text('thumbnail_url'),
	answer: varchar('answer', { length: 255 }),
	hint: text('hint'),
	gridSize: integer('grid_size'),
	orderIndex: integer('order_index'),
	timeLimit: integer('time_limit'),
	maxReveal: integer('max_reveal')
}).existing();

export const legacyImageHintsView = pgView('image_hints', {
	id: integer('id'),
	createdAt: timestamp('created_at'),
	deletedAt: timestamp('deleted_at'),
	imageId: integer('image_id'),
	hint: text('hint'),
	orderIndex: integer('order_index')
}).existing();
