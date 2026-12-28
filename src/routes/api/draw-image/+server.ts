import { env } from '$env/dynamic/private';
import type { RequestHandler } from './$types';

// GET /api/draw-image?url=<R2 public URL>
// Draw Together exports the paper (with its trace images) through a <canvas>. R2's public
// bucket sends no CORS headers, so drawing those images straight onto a canvas would taint
// it and the export would fail. This hands the same bytes back from our own origin.
// Only URLs inside our own R2 bucket are fetched, so it can't be used to reach anything else.

const MAX_BYTES = 10 * 1024 * 1024;
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

export const GET: RequestHandler = async ({ url, fetch }) => {
	const base = env.R2_PUBLIC_URL?.replace(/\/$/, '');
	const target = url.searchParams.get('url') ?? '';
	if (!base || target.length > 500 || !target.startsWith(`${base}/`) || target.includes('..')) {
		return new Response('Bad image url', { status: 400 });
	}

	let res: Response;
	try {
		res = await fetch(target);
	} catch {
		return new Response('Upstream unavailable', { status: 502 });
	}
	if (!res.ok) return new Response('Not found', { status: res.status === 404 ? 404 : 502 });

	const type = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
	if (!IMAGE_TYPES.has(type)) return new Response('Not an image', { status: 415 });
	const body = await res.arrayBuffer();
	if (body.byteLength > MAX_BYTES) return new Response('Too large', { status: 413 });

	return new Response(body, {
		headers: {
			'content-type': type,
			// Files are stored under unique (uuid) keys and never change.
			'cache-control': 'private, max-age=86400'
		}
	});
};
