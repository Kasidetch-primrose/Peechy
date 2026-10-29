// Read-only inventory of the database and the R2 bucket: Postgres version, row count per
// table, and object count/size per R2 prefix. Run it before and after a backup or migration
// and compare the output.
// Usage: node --env-file=prod.env scripts/backup/inventory.mjs [--json out.json] [--db-only]
// --db-only skips R2 (used to check a restored local copy: DATABASE_URL=postgres://...localhost...)
import postgres from 'postgres';
import { S3Client, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { writeFileSync } from 'node:fs';

const dbOnly = process.argv.includes('--db-only');
const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set');
if (!dbOnly) {
	for (const k of ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET_NAME']) {
		if (!process.env[k]) throw new Error(`${k} is not set`);
	}
}

const sql = postgres(url, { max: 1, ssl: new URL(url).hostname === 'localhost' ? false : 'require' });

const [{ server_version }] = await sql`show server_version`;
const tables = await sql`
	select table_schema, table_name from information_schema.tables
	where table_schema not in ('pg_catalog', 'information_schema') and table_type = 'BASE TABLE'
	order by table_schema, table_name`;
const rowCounts = {};
for (const { table_schema, table_name } of tables) {
	const [{ n }] = await sql`select count(*)::int as n from ${sql(table_schema)}.${sql(table_name)}`;
	rowCounts[table_schema === 'public' ? table_name : `${table_schema}.${table_name}`] = n;
}
// Max id per serial table, so a restore can be checked for more than just row counts.
const maxIds = {};
for (const { table_schema, table_name } of tables) {
	if (table_schema !== 'public') continue;
	const [{ has }] = await sql`
		select exists (select 1 from information_schema.columns
			where table_schema = 'public' and table_name = ${table_name}
			and column_name = 'id' and data_type = 'integer') as has`;
	if (!has) continue;
	const [{ m }] = await sql`select max(id)::int as m from ${sql(table_name)}`;
	maxIds[table_name] = m;
}
await sql.end();

const dbReport = { takenAt: new Date().toISOString(), dbHost: new URL(url).hostname, postgresVersion: server_version, rowCounts, maxIds };
if (dbOnly) {
	console.log('db host:', dbReport.dbHost, '| postgres', server_version);
	console.table(rowCounts);
	const jsonIdx = process.argv.indexOf('--json');
	if (jsonIdx !== -1) writeFileSync(process.argv[jsonIdx + 1], JSON.stringify(dbReport, null, 2));
	process.exit(0);
}

const r2 = new S3Client({
	region: 'auto',
	endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
	credentials: {
		accessKeyId: process.env.R2_ACCESS_KEY_ID,
		secretAccessKey: process.env.R2_SECRET_ACCESS_KEY
	}
});
const prefixes = {};
let total = { count: 0, bytes: 0 };
let token;
do {
	const page = await r2.send(
		new ListObjectsV2Command({ Bucket: process.env.R2_BUCKET_NAME, ContinuationToken: token })
	);
	for (const o of page.Contents ?? []) {
		const p = o.Key.includes('/') ? o.Key.slice(0, o.Key.indexOf('/') + 1) : '(root)';
		prefixes[p] ??= { count: 0, bytes: 0 };
		prefixes[p].count++;
		prefixes[p].bytes += o.Size ?? 0;
		total.count++;
		total.bytes += o.Size ?? 0;
	}
	token = page.IsTruncated ? page.NextContinuationToken : undefined;
} while (token);

const report = { ...dbReport, r2: { bucket: process.env.R2_BUCKET_NAME, total, prefixes } };

const mb = (b) => (b / 1024 / 1024).toFixed(1) + ' MB';
console.log('db host:', report.dbHost, '| postgres', server_version);
console.table(rowCounts);
console.log('r2 total:', total.count, 'objects,', mb(total.bytes));
console.table(Object.fromEntries(Object.entries(prefixes).map(([k, v]) => [k, { count: v.count, size: mb(v.bytes) }])));

const jsonIdx = process.argv.indexOf('--json');
if (jsonIdx !== -1) writeFileSync(process.argv[jsonIdx + 1], JSON.stringify(report, null, 2));
