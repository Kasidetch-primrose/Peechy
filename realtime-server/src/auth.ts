import { createHmac, timingSafeEqual } from 'node:crypto';

// Verifies the HS256 token the web app issues at POST /api/realtime/token
// (src/routes/api/realtime/token/+server.ts). Every socket must present one: the player id
// a socket acts as comes from here, never from anything the client sends.

const SECRET = process.env.REALTIME_TOKEN_SECRET;
if (!SECRET) throw new Error('REALTIME_TOKEN_SECRET is not set');

const AUDIENCE = 'peechy-realtime';

export interface RealtimeIdentity {
	playerId: string;
	kind: 'user' | 'guest';
}

function base64UrlDecode(part: string): Buffer {
	return Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

export function verifyRealtimeToken(token: unknown): RealtimeIdentity | null {
	if (typeof token !== 'string' || token.length > 1000) return null;
	const parts = token.split('.');
	if (parts.length !== 3) return null;
	const [headerPart, payloadPart, signaturePart] = parts;

	try {
		const header = JSON.parse(base64UrlDecode(headerPart).toString('utf8'));
		if (header?.alg !== 'HS256') return null;

		const expected = createHmac('sha256', SECRET!).update(`${headerPart}.${payloadPart}`).digest();
		const given = base64UrlDecode(signaturePart);
		if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;

		const payload = JSON.parse(base64UrlDecode(payloadPart).toString('utf8'));
		if (payload?.aud !== AUDIENCE) return null;
		if (typeof payload.exp !== 'number' || payload.exp * 1000 < Date.now()) return null;

		const sub = payload.sub;
		if (payload.kind === 'user' && typeof sub === 'string' && /^\d{1,12}$/.test(sub)) {
			return { playerId: sub, kind: 'user' };
		}
		if (payload.kind === 'guest' && typeof sub === 'string' && /^guest_[0-9a-f]{8,32}$/.test(sub)) {
			return { playerId: sub, kind: 'guest' };
		}
		return null;
	} catch {
		return null;
	}
}

/** Nicknames come from the client: they are display text only, so just tidy them. */
export function cleanPlayerName(name: unknown): string {
	if (typeof name !== 'string') return 'Player';
	const trimmed = name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 24);
	return trimmed || 'Player';
}
