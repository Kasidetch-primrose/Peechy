// Dumps the whole database with pg_dump from the official postgres Docker image (no local
// Postgres install needed). Writes into <out-dir>:
//   peechy.dump       custom format, restore with pg_restore (all schemas, data, sequences)
//   peechy-schema.sql schema only, human readable
//   peechy-toc.txt    pg_restore --list of the dump (what is inside)
// DATABASE_URL is passed to the container as an env var, never on the command line.
// Usage: node --env-file=prod.env scripts/backup/dump-db.mjs <out-dir> [--pg 18]
import { spawnSync } from 'node:child_process';
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const outDir = process.argv[2] && resolve(process.argv[2]);
if (!outDir) throw new Error('usage: dump-db.mjs <out-dir>');
const pgIdx = process.argv.indexOf('--pg');
const image = `postgres:${pgIdx !== -1 ? process.argv[pgIdx + 1] : '18'}`;
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
mkdirSync(outDir, { recursive: true });

function docker(script, { capture = false } = {}) {
	const r = spawnSync(
		'docker',
		['run', '--rm', '-e', 'DATABASE_URL', '-v', `${outDir}:/backup`, image, 'sh', '-c', script],
		{ stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit', env: process.env, encoding: 'utf8' }
	);
	if (r.status !== 0) throw new Error(`docker exited with ${r.status}`);
	return r.stdout;
}

console.log(`pg_dump via ${image} -> ${outDir}`);
docker('pg_dump --version');
docker('pg_dump --format=custom --no-owner --no-acl --file=/backup/peechy.dump "$DATABASE_URL"');
docker('pg_dump --schema-only --no-owner --no-acl --file=/backup/peechy-schema.sql "$DATABASE_URL"');
writeFileSync(join(outDir, 'peechy-toc.txt'), docker('pg_restore --list /backup/peechy.dump', { capture: true }));

for (const f of ['peechy.dump', 'peechy-schema.sql', 'peechy-toc.txt']) {
	console.log(`  ${f}: ${(statSync(join(outDir, f)).size / 1024).toFixed(0)} KB`);
}
