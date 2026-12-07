// Undoes scripts/migrate-0011-media-reveal.mjs and puts the schema back exactly as it was.
// ONLY valid before the code switch (while the app still uses the old images / image_hints
// names). Afterwards new data lives only in the new columns and would be lost: the script
// refuses to run if any media row was created after the migration (i.e. a real upload).
// Dry run by default; --apply commits. --force skips the "new uploads" check.
// Usage: node --env-file=prod.env scripts/rollback-0011-media-reveal.mjs [--apply] [--force]
import postgres from 'postgres';

const apply = process.argv.includes('--apply');
const force = process.argv.includes('--force');
const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set');
const sql = postgres(url, {
	max: 1,
	ssl: ['localhost', '127.0.0.1'].includes(new URL(url).hostname) ? false : 'require',
	onnotice: () => {}
});
const ROLLBACK = Symbol('dry-run rollback');

async function relkind(tx, name) {
	const r = await tx`select c.relkind from pg_class c join pg_namespace n on n.oid = c.relnamespace
		where n.nspname = 'public' and c.relname = ${name}`;
	return r[0]?.relkind ?? null;
}
async function renameConstraint(tx, table, from, to) {
	const [{ has }] = await tx`select exists (select 1 from pg_constraint
		where conrelid = ${'public.' + table}::regclass and conname = ${from}) as has`;
	if (has) await tx.unsafe(`ALTER TABLE "${table}" RENAME CONSTRAINT "${from}" TO "${to}"`);
}

async function rollback(tx) {
	if ((await relkind(tx, 'media')) === 'r' && !force) {
		// Backfilled rows are ready + have no size; real uploads made by new code have a size.
		const [{ n }] = await tx`select count(*)::int as n from media where size_bytes is not null or status = 'pending'`;
		if (n > 0) throw new Error(`${n} media rows look like real uploads made after the migration; use --force to drop them anyway`);
	}
	await tx`DROP TRIGGER IF EXISTS "games_sync_reveal_games" ON "games"`;
	await tx`DROP FUNCTION IF EXISTS "peechy_sync_reveal_games"()`;
	if ((await relkind(tx, 'images')) === 'v') await tx`DROP VIEW "images"`;
	if ((await relkind(tx, 'image_hints')) === 'v') await tx`DROP VIEW "image_hints"`;

	if ((await relkind(tx, 'reveal_images')) === 'r') {
		await tx`ALTER TABLE "reveal_images" DROP COLUMN IF EXISTS "media_id"`;
		await tx`ALTER TABLE "reveal_images" DROP COLUMN IF EXISTS "fit"`;
		await renameConstraint(tx, 'reveal_images', 'reveal_images_pkey', 'images_pkey');
		await renameConstraint(tx, 'reveal_images', 'reveal_images_game_id_games_id_fk', 'images_game_id_games_id_fk');
		await tx`ALTER TABLE "reveal_images" RENAME TO "images"`;
	}
	if ((await relkind(tx, 'reveal_image_hints')) === 'r') {
		await renameConstraint(tx, 'reveal_image_hints', 'reveal_image_hints_pkey', 'image_hints_pkey');
		await renameConstraint(tx, 'reveal_image_hints', 'reveal_image_hints_image_id_reveal_images_id_fk', 'image_hints_image_id_images_id_fk');
		await tx`ALTER TABLE "reveal_image_hints" RENAME TO "image_hints"`;
	}
	await tx`ALTER SEQUENCE IF EXISTS "reveal_images_id_seq" RENAME TO "images_id_seq"`;
	await tx`ALTER SEQUENCE IF EXISTS "reveal_image_hints_id_seq" RENAME TO "image_hints_id_seq"`;
	await tx`DROP INDEX IF EXISTS "reveal_images_media_idx"`;

	await tx`ALTER TABLE "games" DROP COLUMN IF EXISTS "thumbnail_media_id"`;
	await tx`ALTER TABLE "users" DROP COLUMN IF EXISTS "avatar_media_id"`;
	await tx`ALTER TABLE "artworks" DROP COLUMN IF EXISTS "media_id"`;
	await tx`DROP TABLE IF EXISTS "reveal_games"`;
	await tx`ALTER TABLE "games" DROP CONSTRAINT IF EXISTS "games_id_type_uq"`;
	await tx`ALTER TABLE "games" DROP CONSTRAINT IF EXISTS "games_type_check"`;
	await tx`ALTER TABLE "games" DROP COLUMN IF EXISTS "type"`;
	await tx`DROP TABLE IF EXISTS "media"`;
}

console.log('host:', new URL(url).hostname, '| mode:', apply ? 'APPLY' : 'dry run (rolled back)');
try {
	await sql.begin(async (tx) => {
		await rollback(tx);
		if (!apply) throw ROLLBACK;
	});
	console.log('rolled back migration 0011.');
} catch (e) {
	if (e !== ROLLBACK) {
		console.error('FAILED, nothing was changed:', e.message);
		process.exitCode = 1;
	} else console.log('dry run OK. Re-run with --apply to commit.');
} finally {
	await sql.end();
}
