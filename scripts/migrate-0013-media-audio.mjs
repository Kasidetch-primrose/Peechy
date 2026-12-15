// Migration 0013 — media library: audio files, YouTube videos and the 'quiz' purpose (additive).
//
// What it does, in one transaction:
//   1. media.kind may be 'audio' (uploaded sound files in R2)
//   2. media.purpose may be 'quiz' (files uploaded from the quiz builder)
//   3. one YouTube row per owner and video: unique (owner, external_id) for kind = 'youtube'
//      (the owner is owner_id, or owner_token for guests)
//   4. index for the library listed by kind: (owner_id, kind, created_at desc)
//
// Old code keeps working: it only writes kinds and purposes that were already allowed.
// Idempotent: safe to run again. Dry run by default (rolled back at the end).
//
// Usage: node --env-file=prod.env scripts/migrate-0013-media-audio.mjs [--apply]
import postgres from 'postgres';

const apply = process.argv.includes('--apply');
const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set');

const sql = postgres(url, {
	max: 1,
	ssl: ['localhost', '127.0.0.1'].includes(new URL(url).hostname) ? false : 'require',
	onnotice: () => {}
});

const ROLLBACK = Symbol('dry-run rollback');
const report = {};

async function checkDef(tx, name) {
	const r = await tx`select pg_get_constraintdef(oid) as def from pg_constraint
		where conrelid = 'public.media'::regclass and conname = ${name}`;
	return r[0]?.def ?? null;
}

async function migrate(tx) {
	report.before = {
		kind: await checkDef(tx, 'media_kind_check'),
		purpose: await checkDef(tx, 'media_purpose_check')
	};

	// Two rows for the same owner and video would break the unique index below.
	const dupes =
		await tx`select coalesce(owner_id::text, owner_token) as owner, external_id, count(*)::int as n
		from media where kind = 'youtube' group by 1, 2 having count(*) > 1`;
	if (dupes.length) throw new Error(`duplicate youtube rows: ${JSON.stringify(dupes)}`);

	await tx`ALTER TABLE "media" DROP CONSTRAINT IF EXISTS "media_kind_check"`;
	await tx`ALTER TABLE "media" ADD CONSTRAINT "media_kind_check"
		CHECK (kind IN ('image', 'gif', 'audio', 'video', 'youtube'))`;
	await tx`ALTER TABLE "media" DROP CONSTRAINT IF EXISTS "media_purpose_check"`;
	await tx`ALTER TABLE "media" ADD CONSTRAINT "media_purpose_check"
		CHECK (purpose IN ('reveal', 'game-thumbnail', 'avatar', 'artwork', 'reference', 'quiz'))`;

	await tx`CREATE UNIQUE INDEX IF NOT EXISTS "media_youtube_owner_uq"
		ON "media" (coalesce(owner_id::text, owner_token), external_id)
		WHERE (kind)::text = 'youtube'::text`;
	await tx`CREATE INDEX IF NOT EXISTS "media_owner_kind_idx"
		ON "media" (owner_id, kind, created_at DESC) WHERE deleted_at IS NULL`;

	report.after = {
		kind: await checkDef(tx, 'media_kind_check'),
		purpose: await checkDef(tx, 'media_purpose_check'),
		indexes: (
			await tx`select indexname from pg_indexes where tablename = 'media'
				and indexname in ('media_youtube_owner_uq', 'media_owner_kind_idx') order by 1`
		).map((r) => r.indexname)
	};
	if (report.after.indexes.length !== 2) throw new Error('indexes missing after migration');
}

console.log('host:', new URL(url).hostname, '| mode:', apply ? 'APPLY' : 'dry run (rolled back)');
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
