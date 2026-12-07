// Downloads every object in the R2 bucket to <out>/r2/<key> and writes
//   <out>/r2-manifest.json   key, size, contentType, etag, lastModified, sha256 per object
//   <out>/r2-checksums.sha256 in `sha256sum -c` format
// Read-only on R2. Re-runnable: objects already on disk with the right size are not downloaded again.
// Usage: node --env-file=prod.env scripts/backup/backup-r2.mjs <out-dir> [--concurrency 8]
import { S3Client, ListObjectsV2Command, GetObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';

const outDir = process.argv[2];
if (!outDir) throw new Error('usage: backup-r2.mjs <out-dir>');
const concIdx = process.argv.indexOf('--concurrency');
const concurrency = concIdx !== -1 ? Number(process.argv[concIdx + 1]) : 8;
for (const k of ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET_NAME']) {
	if (!process.env[k]) throw new Error(`${k} is not set`);
}
const Bucket = process.env.R2_BUCKET_NAME;
const r2 = new S3Client({
	region: 'auto',
	endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
	credentials: {
		accessKeyId: process.env.R2_ACCESS_KEY_ID,
		secretAccessKey: process.env.R2_SECRET_ACCESS_KEY
	}
});

const filesRoot = resolve(outDir, 'r2');
/** Local path for a key; refuses keys that would escape the backup folder. */
function localPath(key) {
	const p = resolve(filesRoot, ...key.split('/'));
	if (!p.startsWith(filesRoot + sep)) throw new Error(`unsafe key: ${key}`);
	return p;
}

function sha256File(path) {
	return new Promise((ok, fail) => {
		const h = createHash('sha256');
		createReadStream(path).on('data', (d) => h.update(d)).on('end', () => ok(h.digest('hex'))).on('error', fail);
	});
}

// 1. List everything
const listed = [];
let token;
do {
	const page = await r2.send(new ListObjectsV2Command({ Bucket, ContinuationToken: token }));
	for (const o of page.Contents ?? []) listed.push(o);
	token = page.IsTruncated ? page.NextContinuationToken : undefined;
} while (token);
console.log(`listed ${listed.length} objects in ${Bucket}`);

// 2. Download (or reuse) each object
const manifest = [];
const errors = [];
let done = 0;
let downloaded = 0;
async function handle(o) {
	const path = localPath(o.Key);
	try {
		let contentType;
		if (existsSync(path) && statSync(path).size === o.Size) {
			contentType = (await r2.send(new HeadObjectCommand({ Bucket, Key: o.Key }))).ContentType;
		} else {
			mkdirSync(dirname(path), { recursive: true });
			const res = await r2.send(new GetObjectCommand({ Bucket, Key: o.Key }));
			contentType = res.ContentType;
			await pipeline(res.Body, createWriteStream(path));
			downloaded++;
		}
		const size = statSync(path).size;
		if (size !== o.Size) throw new Error(`size mismatch: listed ${o.Size}, got ${size}`);
		manifest.push({
			key: o.Key,
			size,
			contentType: contentType ?? null,
			etag: o.ETag?.replaceAll('"', '') ?? null,
			lastModified: o.LastModified?.toISOString() ?? null,
			sha256: await sha256File(path)
		});
	} catch (e) {
		errors.push({ key: o.Key, error: String(e?.message ?? e) });
	}
	if (++done % 200 === 0 || done === listed.length) console.log(`  ${done}/${listed.length}`);
}
const queue = [...listed];
await Promise.all(
	Array.from({ length: concurrency }, async () => {
		while (queue.length) await handle(queue.shift());
	})
);

// 3. Write manifest + checksums
manifest.sort((a, b) => a.key.localeCompare(b.key));
const totalBytes = manifest.reduce((s, m) => s + m.size, 0);
const zeroByte = manifest.filter((m) => m.size === 0).map((m) => m.key);
writeFileSync(
	join(outDir, 'r2-manifest.json'),
	JSON.stringify(
		{ bucket: Bucket, takenAt: new Date().toISOString(), count: manifest.length, totalBytes, zeroByte, errors, objects: manifest },
		null,
		2
	)
);
writeFileSync(
	join(outDir, 'r2-checksums.sha256'),
	manifest.map((m) => `${m.sha256}  r2/${m.key}`).join('\n') + '\n'
);

console.log(`\nlisted:     ${listed.length}`);
console.log(`in backup:  ${manifest.length} (${(totalBytes / 1024 / 1024).toFixed(1)} MB), ${downloaded} downloaded this run`);
console.log(`zero-byte:  ${zeroByte.length}`);
console.log(`errors:     ${errors.length}`);
for (const e of errors.slice(0, 20)) console.log('  ', e.key, '-', e.error);
if (errors.length || manifest.length !== listed.length) process.exit(1);
