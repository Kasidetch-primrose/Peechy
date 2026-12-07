// Migration 0011 — media library + reveal game tables (EXPAND phase: additive, old code keeps working).
//
// What it does, in one transaction:
//   1. creates `media` (the user media library: image / gif / video / youtube)
//   2. adds `games.type` (only 'reveal' for now) and the 1:1 extension table `reveal_games`
//      (backfilled from games.difficulty; a transitional trigger keeps it in sync while the
//      old code still writes games.difficulty)
//   3. renames images -> reveal_images, image_hints -> reveal_image_hints (sequences and
//      constraints too) and leaves compatibility VIEWS named `images` / `image_hints`, so the
//      current app and realtime-server keep reading and writing through the old names
//   4. adds media_id / fit to reveal_images and *_media_id columns to games, users, artworks
//   5. backfills one `media` row per file already in use (reveal images, game thumbnails,
//      avatars, artworks) and links every row to it. Files in R2 are NOT moved or copied.
//
// Idempotent: safe to run again. Re-running after deploys only fills in rows that are still
// missing (new uploads made by the old code); it never overwrites existing media rows.
// Dry run by default: everything runs inside a transaction that is rolled back at the end.
// Undo (only before the code switch): scripts/rollback-0011-media-reveal.mjs
//
// Usage: node --env-file=prod.env scripts/migrate-0011-media-reveal.mjs [--apply]
//   needs DATABASE_URL and R2_PUBLIC_URL (to tell our R2 files from external URLs)
import postgres from 'postgres';

const apply = process.argv.includes('--apply');
const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set');
const r2Base = process.env.R2_PUBLIC_URL?.replace(/\/+$/, '');
if (!r2Base) throw new Error('R2_PUBLIC_URL is not set');

const sql = postgres(url, {
	max: 1,
	ssl: ['localhost', '127.0.0.1'].includes(new URL(url).hostname) ? false : 'require',
	onnotice: () => {}
});

const ROLLBACK = Symbol('dry-run rollback');
const report = {};

async function exists(tx, name) {
	return (await tx`select to_regclass(${'public.' + name}) as t`)[0].t !== null;
}
async function relkind(tx, name) {
	const r = await tx`select c.relkind from pg_class c join pg_namespace n on n.oid = c.relnamespace
		where n.nspname = 'public' and c.relname = ${name}`;
	return r[0]?.relkind ?? null; // r = table, v = view
}
async function renameConstraint(tx, table, from, to) {
	const [{ has }] = await tx`select exists (select 1 from pg_constraint
		where conrelid = ${'public.' + table}::regclass and conname = ${from}) as has`;
	if (has) await tx.unsafe(`ALTER TABLE "${table}" RENAME CONSTRAINT "${from}" TO "${to}"`);
}
async function addCheck(tx, table, name, expr) {
	await tx.unsafe(`DO $$ BEGIN
		ALTER TABLE "${table}" ADD CONSTRAINT "${name}" CHECK (${expr});
	EXCEPTION WHEN duplicate_object THEN NULL; END $$`);
}

// SQL expressions shared by the backfill. $1 is the R2 public base URL.
const keyOf = (col) => `CASE WHEN ${col} LIKE $1 || '/%' THEN substr(${col}, length($1) + 2) END`;
const extOf = (col) => `lower(substring(${col} from '\\.([A-Za-z0-9]+)(?:[?#].*)?$'))`;
const kindOf = (col) => `CASE WHEN ${extOf(col)} = 'gif' THEN 'gif' ELSE 'image' END`;
const mimeOf = (col) => `CASE ${extOf(col)}
	WHEN 'png' THEN 'image/png' WHEN 'jpg' THEN 'image/jpeg' WHEN 'jpeg' THEN 'image/jpeg'
	WHEN 'webp' THEN 'image/webp' WHEN 'gif' THEN 'image/gif' END`;

async function migrate(tx) {
	// ── 1. media ────────────────────────────────────────────────────────────────────────
	await tx`CREATE TABLE IF NOT EXISTS "media" (
		"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
		"owner_id" integer REFERENCES "users"("id"),
		"owner_token" text,
		"kind" varchar(16) NOT NULL,
		"purpose" varchar(32) NOT NULL,
		"status" varchar(16) NOT NULL DEFAULT 'pending',
		"storage_key" text,
		"url" text NOT NULL,
		"mime" varchar(100),
		"size_bytes" bigint,
		"width" integer,
		"height" integer,
		"duration_ms" integer,
		"poster_url" text,
		"poster_key" text,
		"external_id" varchar(64),
		"sha256" char(64),
		"original_name" varchar(255),
		"created_at" timestamp DEFAULT now() NOT NULL,
		"updated_at" timestamp DEFAULT now() NOT NULL,
		"deleted_at" timestamp
	)`;
	// status = state of the file itself: pending (uploaded, not confirmed yet; GC may remove it
	// after 24h), ready (kept), deleted (file removed from R2). deleted_at = hidden from the user.
	await addCheck(tx, 'media', 'media_kind_check', `kind IN ('image', 'gif', 'video', 'youtube')`);
	await addCheck(tx, 'media', 'media_purpose_check', `purpose IN ('reveal', 'game-thumbnail', 'avatar', 'artwork', 'reference')`);
	await addCheck(tx, 'media', 'media_status_check', `status IN ('pending', 'ready', 'deleted')`);
	await addCheck(tx, 'media', 'media_youtube_check', `kind <> 'youtube' OR (external_id IS NOT NULL AND storage_key IS NULL)`);
	await tx`CREATE UNIQUE INDEX IF NOT EXISTS "media_storage_key_uq" ON "media" ("storage_key") WHERE "storage_key" IS NOT NULL`;
	await tx`CREATE UNIQUE INDEX IF NOT EXISTS "media_url_uq" ON "media" ("url") WHERE "kind" <> 'youtube'`;
	await tx`CREATE INDEX IF NOT EXISTS "media_owner_idx" ON "media" ("owner_id", "created_at" DESC) WHERE "deleted_at" IS NULL`;
	await tx`CREATE INDEX IF NOT EXISTS "media_pending_idx" ON "media" ("created_at") WHERE "status" = 'pending'`;
	await tx`CREATE INDEX IF NOT EXISTS "media_sha256_idx" ON "media" ("owner_id", "sha256") WHERE "sha256" IS NOT NULL`;

	// ── 2. games.type + reveal_games ────────────────────────────────────────────────────
	await tx`ALTER TABLE "games" ADD COLUMN IF NOT EXISTS "type" varchar(32) NOT NULL DEFAULT 'reveal'`;
	await addCheck(tx, 'games', 'games_type_check', `type IN ('reveal')`);
	await tx.unsafe(`DO $$ BEGIN
		ALTER TABLE "games" ADD CONSTRAINT "games_id_type_uq" UNIQUE ("id", "type");
	EXCEPTION WHEN duplicate_table OR duplicate_object THEN NULL; END $$`);
	await tx`CREATE TABLE IF NOT EXISTS "reveal_games" (
		"game_id" integer PRIMARY KEY,
		"game_type" varchar(32) NOT NULL DEFAULT 'reveal',
		"difficulty" varchar(50),
		"created_at" timestamp DEFAULT now() NOT NULL,
		CONSTRAINT "reveal_games_type_check" CHECK ("game_type" = 'reveal'),
		CONSTRAINT "reveal_games_game_fk" FOREIGN KEY ("game_id", "game_type") REFERENCES "games"("id", "type")
	)`;
	// TRANSITIONAL: the old code only writes games.difficulty. Dropped in the code-switch phase.
	await tx`CREATE OR REPLACE FUNCTION "peechy_sync_reveal_games"() RETURNS trigger AS $$
	BEGIN
		IF NEW.type = 'reveal' THEN
			INSERT INTO reveal_games (game_id, difficulty) VALUES (NEW.id, NEW.difficulty)
			ON CONFLICT (game_id) DO UPDATE SET difficulty = EXCLUDED.difficulty;
		END IF;
		RETURN NEW;
	END $$ LANGUAGE plpgsql`;
	await tx`DROP TRIGGER IF EXISTS "games_sync_reveal_games" ON "games"`;
	await tx`CREATE TRIGGER "games_sync_reveal_games" AFTER INSERT OR UPDATE OF "difficulty" ON "games"
		FOR EACH ROW EXECUTE FUNCTION "peechy_sync_reveal_games"()`;
	report.revealGamesInserted = (await tx`INSERT INTO "reveal_games" ("game_id", "difficulty")
		SELECT "id", "difficulty" FROM "games" WHERE "type" = 'reveal'
		ON CONFLICT ("game_id") DO NOTHING`).count;

	// ── 3. rename images / image_hints, keep compatibility views ───────────────────────
	if ((await relkind(tx, 'images')) === 'r') {
		if (await exists(tx, 'reveal_images')) throw new Error('both images (table) and reveal_images exist');
		await tx`ALTER TABLE "images" RENAME TO "reveal_images"`;
	}
	if ((await relkind(tx, 'image_hints')) === 'r') {
		if (await exists(tx, 'reveal_image_hints')) throw new Error('both image_hints (table) and reveal_image_hints exist');
		await tx`ALTER TABLE "image_hints" RENAME TO "reveal_image_hints"`;
	}
	await tx`ALTER SEQUENCE IF EXISTS "images_id_seq" RENAME TO "reveal_images_id_seq"`;
	await tx`ALTER SEQUENCE IF EXISTS "image_hints_id_seq" RENAME TO "reveal_image_hints_id_seq"`;
	await renameConstraint(tx, 'reveal_images', 'images_pkey', 'reveal_images_pkey');
	await renameConstraint(tx, 'reveal_images', 'images_game_id_games_id_fk', 'reveal_images_game_id_games_id_fk');
	await renameConstraint(tx, 'reveal_image_hints', 'image_hints_pkey', 'reveal_image_hints_pkey');
	await renameConstraint(tx, 'reveal_image_hints', 'image_hints_image_id_images_id_fk', 'reveal_image_hints_image_id_reveal_images_id_fk');

	// ── 4. new columns ──────────────────────────────────────────────────────────────────
	const newRevealCols = ['media_id', 'fit'];
	await tx`ALTER TABLE "reveal_images" ADD COLUMN IF NOT EXISTS "media_id" uuid REFERENCES "media"("id")`;
	await tx`ALTER TABLE "reveal_images" ADD COLUMN IF NOT EXISTS "fit" varchar(8) NOT NULL DEFAULT 'contain'`;
	await addCheck(tx, 'reveal_images', 'reveal_images_fit_check', `fit IN ('contain', 'cover')`);
	await tx`CREATE INDEX IF NOT EXISTS "reveal_images_media_idx" ON "reveal_images" ("media_id")`;
	await tx`ALTER TABLE "games" ADD COLUMN IF NOT EXISTS "thumbnail_media_id" uuid REFERENCES "media"("id")`;
	await tx`ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "avatar_media_id" uuid REFERENCES "media"("id")`;
	await tx`ALTER TABLE "artworks" ADD COLUMN IF NOT EXISTS "media_id" uuid REFERENCES "media"("id")`;

	// Views expose exactly the old columns (read from the catalog, so they match production).
	const cols = async (table, skip = []) =>
		(await tx`select column_name from information_schema.columns
			where table_schema = 'public' and table_name = ${table} order by ordinal_position`)
			.map((r) => r.column_name)
			.filter((c) => !skip.includes(c));
	const imgCols = (await cols('reveal_images', newRevealCols)).map((c) => `"${c}"`).join(', ');
	const hintCols = (await cols('reveal_image_hints')).map((c) => `"${c}"`).join(', ');
	if ((await relkind(tx, 'images')) === null) {
		await tx.unsafe(`CREATE VIEW "images" AS SELECT ${imgCols} FROM "reveal_images"`);
	}
	if ((await relkind(tx, 'image_hints')) === null) {
		await tx.unsafe(`CREATE VIEW "image_hints" AS SELECT ${hintCols} FROM "reveal_image_hints"`);
	}

	// ── 5. backfill media + link ────────────────────────────────────────────────────────
	// One media row per distinct URL. A URL used by an active row wins over soft-deleted ones;
	// media only referenced by soft-deleted rows gets that deleted_at (file is still kept).
	const ins = async (label, select) => {
		report[label] = (await tx.unsafe(
			`INSERT INTO "media" ("owner_id", "owner_token", "kind", "purpose", "status", "storage_key", "url",
				"mime", "poster_url", "poster_key", "created_at", "deleted_at")
			SELECT DISTINCT ON (u) owner_id, owner_token, ${kindOf('u')}, purpose, 'ready', ${keyOf('u')}, u,
				${mimeOf('u')}, poster, ${keyOf('poster')}, created_at, deleted_at
			FROM (${select}) s
			WHERE u IS NOT NULL AND u <> ''
			ORDER BY u, (deleted_at IS NULL) DESC, created_at
			ON CONFLICT DO NOTHING`,
			[r2Base]
		)).count;
	};
	await ins('mediaFromRevealImages', `
		SELECT ri.image_url AS u, g.creator_id AS owner_id,
			CASE WHEN g.creator_id IS NULL THEN g.creator_token END AS owner_token,
			'reveal' AS purpose, nullif(ri.thumbnail_url, '') AS poster, ri.created_at,
			coalesce(ri.deleted_at, g.deleted_at) AS deleted_at
		FROM reveal_images ri JOIN games g ON g.id = ri.game_id`);
	await ins('mediaFromGameThumbnails', `
		SELECT g.thumbnail_url AS u, g.creator_id AS owner_id,
			CASE WHEN g.creator_id IS NULL THEN g.creator_token END AS owner_token,
			'game-thumbnail' AS purpose, NULL::text AS poster, g.created_at, g.deleted_at
		FROM games g`);
	await ins('mediaFromAvatars', `
		SELECT u.avatar_url AS u, u.id AS owner_id, NULL::text AS owner_token,
			'avatar' AS purpose, NULL::text AS poster, u.created_at, u.deleted_at
		FROM users u`);
	await ins('mediaFromArtworks', `
		SELECT a.image_url AS u, a.creator_id AS owner_id, NULL::text AS owner_token,
			'artwork' AS purpose, a.thumbnail_url AS poster, a.created_at, a.deleted_at
		FROM artworks a`);

	const link = async (label, q) => (report[label] = (await tx.unsafe(q)).count);
	await link('linkedRevealImages', `UPDATE reveal_images t SET media_id = m.id FROM media m
		WHERE t.media_id IS NULL AND m.url = t.image_url AND m.kind <> 'youtube'`);
	await link('linkedGameThumbnails', `UPDATE games t SET thumbnail_media_id = m.id FROM media m
		WHERE t.thumbnail_media_id IS NULL AND m.url = t.thumbnail_url AND m.kind <> 'youtube'`);
	await link('linkedAvatars', `UPDATE users t SET avatar_media_id = m.id FROM media m
		WHERE t.avatar_media_id IS NULL AND m.url = t.avatar_url AND m.kind <> 'youtube'`);
	await link('linkedArtworks', `UPDATE artworks t SET media_id = m.id FROM media m
		WHERE t.media_id IS NULL AND m.url = t.image_url AND m.kind <> 'youtube'`);

	// ── verification ────────────────────────────────────────────────────────────────────
	const [v] = await tx`select
		(select count(*)::int from reveal_images where media_id is null) as reveal_images_unlinked,
		(select count(*)::int from games where coalesce(thumbnail_url, '') <> '' and thumbnail_media_id is null) as thumbnails_unlinked,
		(select count(*)::int from users where coalesce(avatar_url, '') <> '' and avatar_media_id is null) as avatars_unlinked,
		(select count(*)::int from artworks where media_id is null) as artworks_unlinked,
		(select count(*)::int from games) - (select count(*)::int from reveal_games) as games_without_reveal_row,
		(select count(*)::int from media where storage_key is null) as media_external_urls,
		(select count(*)::int from media) as media_total`;
	report.verify = v;
	const problems = ['reveal_images_unlinked', 'thumbnails_unlinked', 'avatars_unlinked', 'artworks_unlinked', 'games_without_reveal_row']
		.filter((k) => v[k] !== 0);
	if (problems.length) throw new Error(`verification failed: ${problems.map((k) => `${k}=${v[k]}`).join(', ')}`);
}

console.log('host:', new URL(url).hostname, '| mode:', apply ? 'APPLY' : 'dry run (rolled back)');
console.log('r2 base:', r2Base);
try {
	await sql.begin(async (tx) => {
		await migrate(tx);
		if (!apply) throw ROLLBACK;
	});
	console.log('committed.');
} catch (e) {
	if (e !== ROLLBACK) {
		console.error('FAILED, nothing was changed:', e.message);
		process.exitCode = 1;
	} else console.log('dry run OK, rolled back. Re-run with --apply to commit.');
} finally {
	console.log(JSON.stringify(report, null, 2));
	await sql.end();
}
