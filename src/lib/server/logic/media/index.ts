import { db } from '$lib/server/db';
import { media, type MediaPurpose } from '$lib/server/db/MediaModel';
import { revealImages } from '$lib/server/db/RevealImagesModel';
import { games } from '$lib/server/db/GamesModel';
import { quizOptionMedia, quizQuestionMedia, quizOptions, quizQuestions } from '$lib/server/db/QuizModel';
import { keyFromPublicUrl } from '$lib/server/upload';
import { youtubeThumbnailUrl, youtubeWatchUrl } from '$lib/utils/youtube';
import { and, desc, eq, ilike, inArray, isNull, ne, notInArray, sql, type SQL } from 'drizzle-orm';

/** A Drizzle database or transaction handle. */
type Exec = Pick<typeof db, 'select' | 'insert' | 'update'>;

export type MediaOwner = { ownerId: number | null; ownerToken?: string | null };

const MIME_BY_EXT: Record<string, string> = {
	png: 'image/png',
	jpg: 'image/jpeg',
	jpeg: 'image/jpeg',
	webp: 'image/webp',
	gif: 'image/gif',
	mp3: 'audio/mpeg',
	m4a: 'audio/mp4',
	aac: 'audio/aac',
	wav: 'audio/wav',
	webm: 'audio/webm',
	ogg: 'audio/ogg'
};

/** media.kind of an uploaded file of this MIME type. */
function kindOfMime(mime: string | null): 'image' | 'gif' | 'audio' {
	if (mime?.startsWith('audio/')) return 'audio';
	return mime === 'image/gif' ? 'gif' : 'image';
}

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
	const mime = ext ? (MIME_BY_EXT[ext] ?? null) : null;
	const storageKey = keyFromPublicUrl(url);

	const [created] = await exec
		.insert(media)
		.values({
			ownerId: owner.ownerId,
			// a guest's token is only kept when there is no user to own the file
			ownerToken: owner.ownerId === null ? (owner.ownerToken ?? null) : null,
			kind: kindOfMime(mime),
			purpose,
			status: 'ready',
			storageKey,
			url,
			mime,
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
		kind?: 'image' | 'gif' | 'audio'; // worked out from mime when left out
		sizeBytes: number;
		sha256: string;
		width?: number | null;
		height?: number | null;
		durationMs?: number | null;
		originalName?: string | null;
	},
	purpose: MediaPurpose
): Promise<string> {
	const [row] = await db
		.insert(media)
		.values({
			ownerId,
			kind: file.kind ?? kindOfMime(file.mime),
			purpose,
			status: 'ready',
			storageKey: file.key,
			url: file.url,
			mime: file.mime,
			sizeBytes: file.sizeBytes,
			sha256: file.sha256,
			width: file.width ?? null,
			height: file.height ?? null,
			durationMs: file.durationMs ?? null,
			originalName: file.originalName ? file.originalName.slice(0, 255) : null
		})
		.returning({ id: media.id });
	return row.id;
}

/**
 * Returns the id of the owner's media row for a YouTube video, creating it if needed
 * (one row per owner and video: unique index media_youtube_owner_uq). A row the owner had
 * removed from their library comes back. Nothing is stored in R2: the row points at YouTube.
 */
export async function ensureYoutubeMedia(
	exec: Exec,
	videoId: string,
	owner: MediaOwner,
	purpose: MediaPurpose,
	extra: { title?: string | null } = {}
): Promise<string> {
	const ownerToken = owner.ownerId === null ? (owner.ownerToken ?? null) : null;
	const sameOwner =
		owner.ownerId !== null
			? eq(media.ownerId, owner.ownerId)
			: ownerToken !== null
				? and(isNull(media.ownerId), eq(media.ownerToken, ownerToken))
				: and(isNull(media.ownerId), isNull(media.ownerToken));
	const find = async () =>
		(
			await exec
				.select({ id: media.id, originalName: media.originalName, deletedAt: media.deletedAt })
				.from(media)
				.where(and(eq(media.kind, 'youtube'), eq(media.externalId, videoId), sameOwner))
				.limit(1)
		)[0];

	let row = await find();
	if (!row) {
		const [created] = await exec
			.insert(media)
			.values({
				ownerId: owner.ownerId,
				ownerToken,
				kind: 'youtube',
				purpose,
				status: 'ready',
				storageKey: null,
				url: youtubeWatchUrl(videoId),
				externalId: videoId,
				posterUrl: youtubeThumbnailUrl(videoId),
				originalName: extra.title ?? null
			})
			.onConflictDoNothing()
			.returning({ id: media.id });
		if (created) return created.id;
		row = await find(); // created by a request running at the same time
		if (!row) throw new Error(`media row for youtube ${videoId} could not be created or found`);
	}

	const patch: { deletedAt?: null; originalName?: string; updatedAt?: Date } = {};
	if (row.deletedAt) patch.deletedAt = null;
	if (!row.originalName && extra.title) patch.originalName = extra.title;
	if (Object.keys(patch).length) {
		await exec
			.update(media)
			.set({ ...patch, updatedAt: new Date() })
			.where(eq(media.id, row.id));
	}
	return row.id;
}

/** The kinds a library can list. */
export const LIBRARY_KINDS = ['image', 'gif', 'audio', 'youtube'] as const;
export type LibraryKind = (typeof LIBRARY_KINDS)[number];

/** A library item as GET /api/media returns it. */
const libraryFields = {
	id: media.id,
	url: media.url,
	posterUrl: media.posterUrl,
	kind: media.kind,
	purpose: media.purpose,
	mime: media.mime,
	originalName: media.originalName,
	width: media.width,
	height: media.height,
	sizeBytes: media.sizeBytes,
	durationMs: media.durationMs,
	externalId: media.externalId,
	createdAt: media.createdAt
};

/** Escapes LIKE wildcards so a search for "50%" finds that text. */
function likePattern(q: string): string {
	return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/**
 * A user's media library: their media that can be put into a game (files that still exist
 * and that they have not removed; not their avatar or published artworks), newest first,
 * with how often each is used. `kinds` picks what is listed (default: pictures, as before);
 * `q` searches the file name / video title.
 */
export async function listForOwner(
	ownerId: number,
	opts: { page?: number; limit?: number; kinds?: readonly LibraryKind[]; q?: string } = {}
) {
	const page = Math.max(1, opts.page ?? 1);
	const limit = Math.max(1, Math.min(100, opts.limit ?? 40));
	const kinds = opts.kinds?.length ? opts.kinds : (['image', 'gif'] as const);
	const q = opts.q?.trim().slice(0, 100);

	const conditions: SQL[] = [
		eq(media.ownerId, ownerId),
		isNull(media.deletedAt),
		ne(media.status, 'deleted'),
		inArray(media.kind, [...kinds]),
		notInArray(media.purpose, ['avatar', 'artwork'])
	];
	if (q) conditions.push(ilike(media.originalName, likePattern(q)));
	const where = and(...conditions);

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
	const usedInQuiz = sql<number>`(
		(select count(*)::int from ${quizQuestionMedia} qm
			join ${quizQuestions} q on q.id = qm.question_id
			join ${games} g on g.id = q.game_id
			where qm.media_id = ${mediaId} and qm.deleted_at is null and q.deleted_at is null and g.deleted_at is null)
		+
		(select count(*)::int from ${quizOptionMedia} om
			join ${quizOptions} o on o.id = om.option_id
			join ${quizQuestions} q on q.id = o.question_id
			join ${games} g on g.id = q.game_id
			where om.media_id = ${mediaId} and om.deleted_at is null and o.deleted_at is null and q.deleted_at is null and g.deleted_at is null)
	)`;

	const docs = await db
		.select({ ...libraryFields, usedInRounds: rounds, usedAsCover: covers, usedInQuiz })
		.from(media)
		.where(where)
		.orderBy(desc(media.createdAt), desc(media.id))
		.limit(limit)
		.offset((page - 1) * limit);

	return { docs, total, pages: Math.ceil(total / limit) || 1 };
}

/**
 * One library item of this owner, shaped like listForOwner's docs, or null. Used for a
 * YouTube video just added: those are never a round's picture or a cover, so usage is 0.
 */
export async function getForOwner(ownerId: number, id: string) {
	const [row] = await db
		.select(libraryFields)
		.from(media)
		.where(and(eq(media.id, id), eq(media.ownerId, ownerId), isNull(media.deletedAt)));
	return row ? { ...row, usedInRounds: 0, usedAsCover: 0, usedInQuiz: 0 } : null;
}

/**
 * Hides one item from its owner's library (soft delete; the file stays for the games using
 * it). False when this owner has no such item.
 */
export async function removeForOwner(ownerId: number, id: string): Promise<boolean> {
	const rows = await db
		.update(media)
		.set({ deletedAt: new Date(), updatedAt: new Date() })
		.where(and(eq(media.id, id), eq(media.ownerId, ownerId), isNull(media.deletedAt)))
		.returning({ id: media.id });
	return rows.length > 0;
}

/** Marks the media row of an R2 object whose file was just deleted. */
export async function markFileDeleted(exec: Exec, storageKey: string): Promise<void> {
	await exec
		.update(media)
		.set({ status: 'deleted', updatedAt: new Date() })
		.where(eq(media.storageKey, storageKey));
}
