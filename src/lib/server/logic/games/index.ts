import { db } from '$lib/server/db';
import { games, type GameType } from '$lib/server/db/GamesModel';
import { revealGames } from '$lib/server/db/RevealGamesModel';
import { quizQuestions } from '$lib/server/db/QuizModel';
import { userGameLikes, users } from '$lib/server/db/UserModel';
import { ensureMediaForUrl } from '$lib/server/logic/media';
import { eq, isNull, ilike, and, inArray, sql, desc, lt } from 'drizzle-orm';

// ---------------------------------------------------------------------------
// Payload types (mirrors Go's dto/request_search pattern)
// ---------------------------------------------------------------------------

export type CreateGameData = {
	name: string;
	description?: string;
	creatorId: number | null;
	creatorToken?: string;
	difficulty?: string;
	isPublic?: boolean;
	thumbnailUrl?: string;
	thumbnailPositionX?: number;
	thumbnailPositionY?: number;
};

export type UpdateGameData = Partial<Omit<CreateGameData, 'creatorId' | 'thumbnailUrl'>> & {
	thumbnailUrl?: string | null;
};

export type PaginateGamesPayload = {
	search?: string;
	difficulty?: string;
	type?: GameType;
	creatorId?: number;
	isPublic?: boolean;
	viewerUserId?: number;
	likedByUserId?: number;
	page?: number;
	limit?: number;
};

// ---------------------------------------------------------------------------
// Logic functions (mirrors Go logic/project/main.go)
// ---------------------------------------------------------------------------

// Every game is a reveal game for now. A game is created as the core `games` row plus its
// type's extension row (reveal_games), in one transaction.
export async function createOne(data: CreateGameData) {
	return db.transaction(async (tx) => {
		const thumbnailMediaId = await ensureMediaForUrl(
			tx,
			data.thumbnailUrl,
			{ ownerId: data.creatorId, ownerToken: data.creatorToken },
			'game-thumbnail'
		);
		// difficulty is still written to games too (legacy column, dropped in the contract phase)
		const [created] = await tx
			.insert(games)
			.values({ ...data, type: 'reveal', thumbnailMediaId })
			.returning();
		await tx
			.insert(revealGames)
			.values({ gameId: created.id, difficulty: data.difficulty ?? null })
			.onConflictDoUpdate({ target: revealGames.gameId, set: { difficulty: data.difficulty ?? null } });
		return created;
	});
}

const publicGameFields = {
	id: games.id,
	type: games.type,
	createdAt: games.createdAt,
	deletedAt: games.deletedAt,
	name: games.name,
	description: games.description,
	creatorId: games.creatorId,
	difficulty: revealGames.difficulty,
	isPublic: games.isPublic,
	likes: games.likes,
	playCount: games.playCount,
	thumbnailUrl: games.thumbnailUrl,
	thumbnailPositionX: games.thumbnailPositionX,
	thumbnailPositionY: games.thumbnailPositionY
};

export async function getOne(id: number) {
	const [item] = await db
		// creatorUsername is null for games made by guests (no creatorId)
		.select({
			...publicGameFields,
			creatorUsername: users.username,
			creatorAvatarUrl: users.avatarUrl,
			creatorAvatarCrop: users.avatarCrop
		})
		.from(games)
		.leftJoin(revealGames, eq(revealGames.gameId, games.id))
		.leftJoin(users, eq(users.id, games.creatorId))
		.where(and(eq(games.id, id), isNull(games.deletedAt)));
	if (!item) return null;
	if (item.type === 'quiz') {
		const [{ count }] = await db
			.select({ count: sql<number>`count(*)::int` })
			.from(quizQuestions)
			.where(and(eq(quizQuestions.gameId, item.id), isNull(quizQuestions.deletedAt)));
		return { ...item, questionCount: count };
	}
	return item;
}

export async function updateOne(id: number, data: UpdateGameData) {
	return db.transaction(async (tx) => {
		const [current] = await tx
			.select({ creatorId: games.creatorId, creatorToken: games.creatorToken })
			.from(games)
			.where(and(eq(games.id, id), isNull(games.deletedAt)));
		if (!current) return null;

		const patch: UpdateGameData & { thumbnailMediaId?: string | null } = { ...data };
		if (data.thumbnailUrl !== undefined) {
			patch.thumbnailMediaId = await ensureMediaForUrl(
				tx,
				data.thumbnailUrl,
				{ ownerId: current.creatorId, ownerToken: current.creatorToken },
				'game-thumbnail'
			);
		}
		if (Object.keys(patch).length > 0) {
			await tx.update(games).set(patch).where(eq(games.id, id));
		}
		if (data.difficulty !== undefined) {
			await tx
				.insert(revealGames)
				.values({ gameId: id, difficulty: data.difficulty ?? null })
				.onConflictDoUpdate({ target: revealGames.gameId, set: { difficulty: data.difficulty ?? null } });
		}

		const [updated] = await tx
			.select(publicGameFields)
			.from(games)
			.leftJoin(revealGames, eq(revealGames.gameId, games.id))
			.where(eq(games.id, id));
		return updated ?? null;
	});
}

/**
 * Throws 'Game not found' or 'Unauthorized' if the caller (by userId or
 * anonymous creatorToken) does not own the game. Admins bypass ownership.
 * Resolves silently otherwise.
 */
export async function verifyGameOwnership(
	id: number,
	auth: { userId?: number; creatorToken?: string; isAdmin?: boolean }
): Promise<void> {
	const [row] = await db
		.select({ creatorId: games.creatorId, creatorToken: games.creatorToken })
		.from(games)
		.where(and(eq(games.id, id), isNull(games.deletedAt)));

	if (!row) throw new Error('Game not found');

	if (auth.isAdmin) return;

	if (auth.userId !== undefined && auth.userId !== null) {
		if (row.creatorId !== auth.userId) throw new Error('Unauthorized');
	} else if (auth.creatorToken) {
		if (!row.creatorToken || row.creatorToken !== auth.creatorToken) throw new Error('Unauthorized');
	} else {
		throw new Error('Unauthorized');
	}
}

export async function deleteOne(
	id: number,
	auth: { userId?: number; creatorToken?: string; isAdmin?: boolean }
) {
	const [row] = await db
		.select({ creatorId: games.creatorId, creatorToken: games.creatorToken })
		.from(games)
		.where(and(eq(games.id, id), isNull(games.deletedAt)));

	if (!row) return null;

	if (!auth.isAdmin) {
		if (auth.userId !== undefined && auth.userId !== null) {
			if (row.creatorId !== auth.userId) throw new Error('Unauthorized');
		} else if (auth.creatorToken) {
			if (!row.creatorToken || row.creatorToken !== auth.creatorToken) throw new Error('Unauthorized');
		} else {
			throw new Error('Unauthorized');
		}
	}

	const [deleted] = await db
		.update(games)
		.set({ deletedAt: new Date() })
		.where(and(eq(games.id, id), isNull(games.deletedAt)))
		.returning();

	return deleted ?? null;
}

export async function purgeExpiredAnonymousGames() {
	const cutoff = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000);
	await db
		.update(games)
		.set({ deletedAt: new Date() })
		.where(and(isNull(games.creatorId), isNull(games.deletedAt), lt(games.createdAt, cutoff)));
}

export async function deleteMany(ids: number[]) {
	if (ids.length === 0) return;
	await db
		.update(games)
		.set({ deletedAt: new Date() })
		.where(and(inArray(games.id, ids), isNull(games.deletedAt)));
}

export async function deleteWithToken(ids: number[], creatorToken: string) {
	if (ids.length === 0) return;
	const rows = await db
		.select({ id: games.id, creatorToken: games.creatorToken })
		.from(games)
		.where(and(inArray(games.id, ids), isNull(games.deletedAt)));

	for (const row of rows) {
		if (row.creatorToken === null || row.creatorToken !== creatorToken) {
			throw new Error('Unauthorized');
		}
	}

	await db
		.update(games)
		.set({ deletedAt: new Date() })
		.where(and(inArray(games.id, ids), isNull(games.deletedAt)));
}

export async function paginate(payload: PaginateGamesPayload) {
	const page = Math.max(1, payload.page ?? 1);
	const limit = Math.max(1, Math.min(100, payload.limit ?? 20));
	const offset = (page - 1) * limit;

	let likedGameIds: number[] | undefined;
	if (payload.likedByUserId) {
		const likedRows = await db
			.select({ gameId: userGameLikes.gameId })
			.from(userGameLikes)
			.where(eq(userGameLikes.userId, payload.likedByUserId));
		likedGameIds = likedRows.map((row) => row.gameId);
	}

	const where = and(
		isNull(games.deletedAt),
		payload.search ? ilike(games.name, `%${payload.search}%`) : undefined,
		payload.difficulty ? eq(revealGames.difficulty, payload.difficulty) : undefined,
		payload.type ? eq(games.type, payload.type) : undefined,
		payload.creatorId ? eq(games.creatorId, payload.creatorId) : undefined,
		payload.isPublic !== undefined ? eq(games.isPublic, payload.isPublic) : undefined,
		likedGameIds ? inArray(games.id, likedGameIds.length > 0 ? likedGameIds : [-1]) : undefined
	);

	const [{ total }] = await db
		.select({ total: sql<number>`count(*)::int` })
		.from(games)
		.leftJoin(revealGames, eq(revealGames.gameId, games.id))
		.where(where);

	const items = await db
		// creatorUsername is null for games made by guests (no creatorId)
		.select({
			...publicGameFields,
			creatorUsername: users.username,
			creatorAvatarUrl: users.avatarUrl,
			creatorAvatarCrop: users.avatarCrop
		})
		.from(games)
		.leftJoin(revealGames, eq(revealGames.gameId, games.id))
		.leftJoin(users, eq(users.id, games.creatorId))
		.where(where)
		.orderBy(desc(games.createdAt))
		.limit(limit)
		.offset(offset);

	let itemsWithLiked = items.map((item) => ({ ...item, isLiked: false }));

	if (payload.viewerUserId && items.length > 0) {
		const likedRows = await db
			.select({ gameId: userGameLikes.gameId })
			.from(userGameLikes)
			.where(
				and(
					eq(userGameLikes.userId, payload.viewerUserId),
					inArray(
						userGameLikes.gameId,
						items.map((item) => item.id)
					)
				)
			);

		const likedSet = new Set(likedRows.map((row) => row.gameId));
		itemsWithLiked = items.map((item) => ({ ...item, isLiked: likedSet.has(item.id) }));
	}

	const pages = Math.ceil(total / limit) || 1;
	return { items: itemsWithLiked, total, pages };
}

export async function listAll() {
	return db
		.select({ id: games.id, name: games.name, difficulty: revealGames.difficulty })
		.from(games)
		.leftJoin(revealGames, eq(revealGames.gameId, games.id))
		.where(isNull(games.deletedAt))
		.orderBy(games.name);
}

export async function incrementPlayCount(id: number) {
	const [updated] = await db
		.update(games)
		.set({ playCount: sql`coalesce(${games.playCount}, 0) + 1` })
		.where(and(eq(games.id, id), isNull(games.deletedAt)))
		.returning({ id: games.id, playCount: games.playCount });

	return updated ?? null;
}

export async function toggleLike(gameId: number, userId: number) {
	const existing = await db
		.select({ gameId: userGameLikes.gameId })
		.from(userGameLikes)
		.where(and(eq(userGameLikes.gameId, gameId), eq(userGameLikes.userId, userId)))
		.limit(1);

	const hasLiked = existing.length > 0;

	if (hasLiked) {
		await db
			.delete(userGameLikes)
			.where(and(eq(userGameLikes.gameId, gameId), eq(userGameLikes.userId, userId)));

		const [updated] = await db
			.update(games)
			.set({ likes: sql`greatest(coalesce(${games.likes}, 0) - 1, 0)` })
			.where(and(eq(games.id, gameId), isNull(games.deletedAt)))
			.returning({ likes: games.likes });

		return { liked: false, likes: updated?.likes ?? 0 };
	}

	await db.insert(userGameLikes).values({ gameId, userId }).onConflictDoNothing();

	const [updated] = await db
		.update(games)
		.set({ likes: sql`coalesce(${games.likes}, 0) + 1` })
		.where(and(eq(games.id, gameId), isNull(games.deletedAt)))
		.returning({ likes: games.likes });

	return { liked: true, likes: updated?.likes ?? 1 };
}
