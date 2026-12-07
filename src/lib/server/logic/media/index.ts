import { db } from '$lib/server/db';
import { media, type MediaPurpose } from '$lib/server/db/MediaModel';
import { revealImages } from '$lib/server/db/RevealImagesModel';
import { games } from '$lib/server/db/GamesModel';
import { keyFromPublicUrl } from '$lib/server/upload';
import { and, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';

/** A Drizzle database or transaction handle. */
type Exec = Pick<typeof db, 'select' | 'insert' | 'update'>;

export type MediaOwner = { ownerId: number | null; ownerToken?: string | null };

const MIME_BY_EXT: Record<string, string> = {
	png: 'image/png',
	jpg: 'image/jpeg',
	jpeg: 'image/jpeg',
	webp: 'image/webp',
	gif: 'image/gif'
};

function extensionOf(url: string): string | null {
	const m = /\.([A-Za-z0-9]+)(?:[?#].*)?$/.exec(url);
	return m ? m[1].toLowerCase() : null;
}

/**
 * Returns the id of the media row for a file URL, creating it if needed (same rules as the
 * migration 0011 backfill: one row per URL, R2 files get their storage key, external URLs none).
 * A URL that is used again is taken back out of the owner's "deleted" list.
 * Returns null for an empty URL.
 */
export async function ensureMediaForUrl(
	exec: Exec,
	url: string | null | undefined,
	owner: MediaOwner,
	purpose: MediaPurpose,
	extra: { posterUrl?: string | null } = {}
): Promise<string | null> {
	if (!url) return null;
	const ext = extensionOf(url);
	const storageKey = keyFromPublicUrl(url);

	const [created] = await exec
		.insert(media)
		.values({
			ownerId: owner.ownerId,
			// a guest's token is only kept when there is no user to own the file
			ownerToken: owner.ownerId === null ? (owner.ownerToken ?? null) : null,
			kind: ext === 'gif' ? 'gif' : 'image',
			purpose,
			status: 'ready',
			storageKey,
			url,
			mime: ext ? (MIME_BY_EXT[ext] ?? null) : null,
			posterUrl: extra.posterUrl ?? null,
			posterKey: extra.posterUrl ? keyFromPublicUrl(extra.posterUrl) : null
		})
		.onConflictDoNothing()
		.returning({ id: media.id });
	if (created) return created.id;

	// Already known (by URL, or by R2 key under a different public URL).
	const [existing] = await exec
		.select({ id: media.id })
		.from(media)
		.where(
			storageKey
				? sql`${media.url} = ${url} AND ${media.kind} <> 'youtube' OR ${media.storageKey} = ${storageKey}`
				: and(eq(media.url, url), ne(media.kind, 'youtube'))
		)
		.limit(1);
	if (!existing) throw new Error(`media row for ${url} could not be created or found`);

	await exec
		.update(media)
		.set({ deletedAt: null, updatedAt: new Date() })
		.where(and(eq(media.id, existing.id), sql`${media.deletedAt} IS NOT NULL`));
	return existing.id;
}

/**
 * Records a file a logged-in user just uploaded, so it is in their library straight away
 * (before any game is saved). It is kept ('ready'): the user can reuse it later even if the
 * game they were making is never saved. Saving a game later finds this same row by URL.
 */
export async function recordUpload(
	ownerId: number,
	file: {
		key: string;
		url: string;
		mime: string;
		sizeBytes: number;
		sha256: string;
		width?: number | null;
		height?: number | null;
		originalName?: string | null;
	},
	purpose: MediaPurpose
): Promise<string> {
	const [row] = await db
		.insert(media)
		.values({
			ownerId,
			kind: file.mime === 'image/gif' ? 'gif' : 'image',
			purpose,
			status: 'ready',
			storageKey: file.key,
			url: file.url,
			mime: file.mime,
			sizeBytes: file.sizeBytes,
			sha256: file.sha256,
			width: file.width ?? null,
			height: file.height ?? null,
			originalName: file.originalName ? file.originalName.slice(0, 255) : null
		})
		.returning({ id: media.id });
	return row.id;
}

/**
 * A user's picture library: their media that can be put into a game (images and GIFs whose
 * file still exists and that they have not removed), newest first, with how often each is used.
 */
export async function listForOwner(ownerId: number, opts: { page?: number; limit?: number } = {}) {
	const page = Math.max(1, opts.page ?? 1);
	const limit = Math.max(1, Math.min(100, opts.limit ?? 40));
	const where = and(
		eq(media.ownerId, ownerId),
		isNull(media.deletedAt),
		ne(media.status, 'deleted'),
		inArray(media.kind, ['image', 'gif']),
		inArray(media.purpose, ['reveal', 'game-thumbnail', 'reference'])
	);

	const [{ total }] = await db.select({ total: sql<number>`count(*)::int` }).from(media).where(where);

	// Usage counts only active rounds / covers in games that are not deleted.
	// The outer id is spelled out as "media"."id": in a one-table select Drizzle renders
	// ${media.id} as a bare "id", which is ambiguous inside these subqueries.
	const mediaId = sql`"media"."id"`;
	const rounds = sql<number>`(select count(*)::int from ${revealImages} ri
		join ${games} g on g.id = ri.game_id
		where ri.media_id = ${mediaId} and ri.deleted_at is null and g.deleted_at is null)`;
	const covers = sql<number>`(select count(*)::int from ${games} g
		where g.thumbnail_media_id = ${mediaId} and g.deleted_at is null)`;

	const docs = await db
		.select({
			id: media.id,
			url: media.url,
			posterUrl: media.posterUrl,
			kind: media.kind,
			purpose: media.purpose,
			originalName: media.originalName,
			width: media.width,
			height: media.height,
			createdAt: media.createdAt,
			usedInRounds: rounds,
			usedAsCover: covers
		})
		.from(media)
		.where(where)
		.orderBy(desc(media.createdAt), desc(media.id))
		.limit(limit)
		.offset((page - 1) * limit);

	return { docs, total, pages: Math.ceil(total / limit) || 1 };
}

/** Marks the media row of an R2 object whose file was just deleted. */
export async function markFileDeleted(exec: Exec, storageKey: string): Promise<void> {
	await exec
		.update(media)
		.set({ status: 'deleted', updatedAt: new Date() })
		.where(eq(media.storageKey, storageKey));
}
