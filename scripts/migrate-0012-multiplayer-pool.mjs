// Applies drizzle/0012_multiplayer_pool.sql (idempotent).
// Usage: node --env-file=prod.env scripts/migrate-0012-multiplayer-pool.mjs
import postgres from 'postgres';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set');

const sql = postgres(url, { max: 1, ssl: new URL(url).hostname === 'localhost' ? false : 'require' });
const columns = async () =>
	(
		await sql`select table_name, column_name, is_nullable from information_schema.columns
			where table_name in ('multiplayer_rooms', 'multiplayer_results')
			  and column_name in ('game_id', 'host_id', 'mode', 'grid_size', 'max_reveal', 'image_count', 'guess_score', 'upload_score')
			order by table_name, column_name`
	)
		.map((c) => `${c.table_name}.${c.column_name}${c.is_nullable === 'YES' ? '?' : ''}`)
		.join(', ');

console.log('host:', new URL(url).hostname);
console.log('before:', await columns());
await sql.begin(async (tx) => {
	await tx`ALTER TABLE "multiplayer_rooms" ALTER COLUMN "game_id" DROP NOT NULL`;
	await tx`ALTER TABLE "multiplayer_rooms" ALTER COLUMN "host_id" DROP NOT NULL`;
	await tx`ALTER TABLE "multiplayer_rooms" ADD COLUMN IF NOT EXISTS "mode" varchar(16) DEFAULT 'game' NOT NULL`;
	await tx`ALTER TABLE "multiplayer_rooms" ADD COLUMN IF NOT EXISTS "grid_size" integer`;
	await tx`ALTER TABLE "multiplayer_rooms" ADD COLUMN IF NOT EXISTS "max_reveal" integer`;
	await tx`ALTER TABLE "multiplayer_rooms" ADD COLUMN IF NOT EXISTS "image_count" integer`;
	await tx`ALTER TABLE "multiplayer_results" ADD COLUMN IF NOT EXISTS "guess_score" integer DEFAULT 0 NOT NULL`;
	await tx`ALTER TABLE "multiplayer_results" ADD COLUMN IF NOT EXISTS "upload_score" integer DEFAULT 0 NOT NULL`;
});
console.log('after: ', await columns());
await sql.end();
