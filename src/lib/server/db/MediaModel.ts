import {
	pgTable,
	uuid,
	integer,
	text,
	varchar,
	bigint,
	char,
	timestamp,
	index,
	uniqueIndex,
	foreignKey,
	check,
	type PgTableExtraConfigValue
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { users } from './UserModel';

// The user media library: one row per file (or YouTube video) that something in Peechy uses.
// Created by migration 0011; audio, the 'quiz' purpose and one YouTube row per owner: 0013.
// Rows are referenced by reveal_images.media_id,
// games.thumbnail_media_id, users.avatar_media_id and artworks.media_id.
//   status     = state of the file itself: pending (uploaded, not confirmed; GC may remove it),
//                ready (kept), deleted (file removed from R2)
//   deleted_at = hidden from the owner's library (the file may still be in use)
export const media = pgTable(
	'media',
	{
		id: uuid('id').defaultRandom().primaryKey(),
		ownerId: integer('owner_id'), // null = guest (see ownerToken)
		ownerToken: text('owner_token'), // the guest game's creator_token
		kind: varchar('kind', { length: 16 }).notNull().$type<MediaKind>(),
		purpose: varchar('purpose', { length: 32 }).notNull().$type<MediaPurpose>(),
		status: varchar('status', { length: 16 }).default('pending').notNull().$type<MediaStatus>(),
		storageKey: text('storage_key'), // R2 key; null for external URLs and YouTube
		url: text('url').notNull(),
		mime: varchar('mime', { length: 100 }),
		sizeBytes: bigint('size_bytes', { mode: 'number' }),
		width: integer('width'),
		height: integer('height'),
		durationMs: integer('duration_ms'),
		posterUrl: text('poster_url'),
		posterKey: text('poster_key'),
		externalId: varchar('external_id', { length: 64 }),
		sha256: char('sha256', { length: 64 }),
		originalName: varchar('original_name', { length: 255 }),
		createdAt: timestamp('created_at').defaultNow().notNull(),
		updatedAt: timestamp('updated_at').defaultNow().notNull(),
		deletedAt: timestamp('deleted_at')
	},
	// Return type spelled out: media and users reference each other, which TS can't infer.
	(t): PgTableExtraConfigValue[] => [
		foreignKey({ columns: [t.ownerId], foreignColumns: [users.id], name: 'media_owner_id_fkey' }),
		uniqueIndex('media_storage_key_uq').on(t.storageKey).where(sql`storage_key IS NOT NULL`),
		uniqueIndex('media_url_uq').on(t.url).where(sql`(kind)::text <> 'youtube'::text`),
		index('media_owner_idx').on(t.ownerId, t.createdAt.desc().nullsFirst()).where(sql`deleted_at IS NULL`),
		index('media_pending_idx').on(t.createdAt).where(sql`(status)::text = 'pending'::text`),
		index('media_sha256_idx').on(t.ownerId, t.sha256).where(sql`sha256 IS NOT NULL`),
		index('media_owner_kind_idx')
			.on(t.ownerId, t.kind, t.createdAt.desc().nullsFirst())
			.where(sql`deleted_at IS NULL`),
		// one row per owner (user, or guest game token) and YouTube video
		uniqueIndex('media_youtube_owner_uq')
			.on(sql`coalesce((owner_id)::text, owner_token)`, t.externalId)
			.where(sql`(kind)::text = 'youtube'::text`),
		check('media_kind_check', sql`kind IN ('image', 'gif', 'audio', 'video', 'youtube')`),
		check(
			'media_purpose_check',
			sql`purpose IN ('reveal', 'game-thumbnail', 'avatar', 'artwork', 'reference', 'quiz')`
		),
		check('media_status_check', sql`status IN ('pending', 'ready', 'deleted')`),
		check('media_youtube_check', sql`kind <> 'youtube' OR (external_id IS NOT NULL AND storage_key IS NULL)`)
	]
);

export type MediaKind = 'image' | 'gif' | 'audio' | 'video' | 'youtube';
export type MediaPurpose = 'reveal' | 'game-thumbnail' | 'avatar' | 'artwork' | 'reference' | 'quiz';
export type MediaStatus = 'pending' | 'ready' | 'deleted';
