import { db } from '$lib/server/db';
import { media, type MediaPurpose } from '$lib/server/db/MediaModel';
import { keyFromPublicUrl } from '$lib/server/upload';
import { and, eq, ne, sql } from 'drizzle-orm';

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

/** Marks the media row of an R2 object whose file was just deleted. */
export async function markFileDeleted(exec: Exec, storageKey: string): Promise<void> {
	await exec
		.update(media)
		.set({ status: 'deleted', updatedAt: new Date() })
		.where(eq(media.storageKey, storageKey));
}
