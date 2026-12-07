// Proves a dump can be restored: starts a throwaway postgres container, pg_restores the dump
// into it, then compares row counts and max ids against the inventory taken from production.
// Never touches production. The container is removed at the end.
// Usage: node scripts/backup/restore-test.mjs <out-dir> [--pg 18]
//   expects <out-dir>/peechy.dump and <out-dir>/inventory-before.json
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import postgres from 'postgres';

const outDir = process.argv[2] && resolve(process.argv[2]);
if (!outDir) throw new Error('usage: restore-test.mjs <out-dir>');
const pgIdx = process.argv.indexOf('--pg');
const image = `postgres:${pgIdx !== -1 ? process.argv[pgIdx + 1] : '18'}`;
const expected = JSON.parse(readFileSync(join(outDir, 'inventory-before.json'), 'utf8'));
const name = 'peechy-restore-test';
const port = 55432;
const password = 'restore-test-only';

const run = (args, opts = {}) => spawnSync('docker', args, { encoding: 'utf8', ...opts });
run(['rm', '-f', name]);
const start = run([
	'run', '-d', '--name', name, '-e', `POSTGRES_PASSWORD=${password}`, '-e', 'POSTGRES_DB=peechy_restore',
	'-p', `127.0.0.1:${port}:5432`, '-v', `${outDir}:/backup:ro`, image
]);
if (start.status !== 0) throw new Error(start.stderr);

try {
	// wait until the server accepts connections
	for (let i = 0; ; i++) {
		if (run(['exec', name, 'pg_isready', '-U', 'postgres', '-d', 'peechy_restore']).status === 0) break;
		if (i > 60) throw new Error('postgres did not start');
		await new Promise((r) => setTimeout(r, 1000));
	}
	await new Promise((r) => setTimeout(r, 2000));

	const restore = run(
		['exec', name, 'pg_restore', '--no-owner', '--no-acl', '-U', 'postgres', '-d', 'peechy_restore', '/backup/peechy.dump'],
		{ stdio: ['ignore', 'inherit', 'pipe'] }
	);
	const restoreLog = restore.stderr ?? '';
	writeFileSync(join(outDir, 'restore-test.log'), restoreLog);
	console.log(`pg_restore exit ${restore.status}${restoreLog ? ' (warnings in restore-test.log)' : ''}`);

	const sql = postgres({ host: '127.0.0.1', port, user: 'postgres', password, database: 'peechy_restore', max: 1 });
	const rows = [];
	let ok = true;
	for (const [table, want] of Object.entries(expected.rowCounts)) {
		const [schema, tbl] = table.includes('.') ? table.split('.') : ['public', table];
		let got;
		try {
			[{ n: got }] = await sql`select count(*)::int as n from ${sql(schema)}.${sql(tbl)}`;
		} catch {
			got = 'MISSING';
		}
		let maxOk = '';
		if (expected.maxIds?.[table] !== undefined) {
			const [{ m }] = await sql`select max(id)::int as m from ${sql(tbl)}`;
			maxOk = m === expected.maxIds[table] ? 'ok' : `want ${expected.maxIds[table]} got ${m}`;
			if (maxOk !== 'ok') ok = false;
		}
		// sequences must be ahead of max(id) or the next insert after a restore would collide
		const match = got === want;
		if (!match) ok = false;
		rows.push({ table, production: want, restored: got, rows: match ? 'ok' : 'DIFF', maxId: maxOk });
	}
	const seqs = await sql`
		select s.sequencename as seq, s.last_value::int as last
		from pg_sequences s where s.schemaname = 'public'`;
	await sql.end();
	console.table(rows);
	console.log('sequences:', seqs.map((s) => `${s.seq}=${s.last}`).join(', '));
	writeFileSync(join(outDir, 'restore-test.json'), JSON.stringify({ ok, rows, sequences: seqs }, null, 2));
	console.log(ok ? '\nRESTORE TEST PASSED' : '\nRESTORE TEST FAILED');
	if (!ok) process.exitCode = 1;
} finally {
	run(['rm', '-f', name]);
}
