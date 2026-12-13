import { json } from '@sveltejs/kit';
import jwt from 'jsonwebtoken';
import { randomBytes } from 'node:crypto';
import { env } from '$env/dynamic/private';
import { extractAuth } from '$lib/server/request-auth';
import type { RequestHandler } from './$types';

// Issues the token the realtime server (realtime-server/src/auth.ts) checks on every socket
// connection, so a player can no longer claim someone else's id in the handshake.
//   logged in → sub = the user id (short-lived; the client fetches a new one per connection)
//   guest     → sub = a guest id this server made up. The token itself is the guest's proof of
//               identity and is kept in localStorage; the bare id (which every room-mate sees)
//               is worthless without it.
// The secret is shared with realtime-server only, never with the app's own auth tokens.

const USER_TOKEN_SECONDS = 12 * 60 * 60;
const GUEST_TOKEN_SECONDS = 180 * 24 * 60 * 60;
const AUDIENCE = 'peechy-realtime';

type Claims = { sub: string; kind: 'user' | 'guest' };

function secret(): string {
	const value = env.REALTIME_TOKEN_SECRET;
	if (!value) throw new Error('REALTIME_TOKEN_SECRET is not set');
	return value;
}

function sign(claims: Claims, seconds: number): string {
	return jwt.sign(claims, secret(), { algorithm: 'HS256', audience: AUDIENCE, expiresIn: seconds });
}

function readGuestToken(token: unknown): string | null {
	if (typeof token !== 'string' || token.length > 1000) return null;
	try {
		const claims = jwt.verify(token, secret(), { algorithms: ['HS256'], audience: AUDIENCE }) as Claims;
		return claims.kind === 'guest' && /^guest_[0-9a-f]{8,32}$/.test(claims.sub) ? claims.sub : null;
	} catch {
		return null;
	}
}

export const POST: RequestHandler = async ({ request }) => {
	let body: Record<string, unknown> = {};
	try {
		body = await request.json();
	} catch {
		// no body is fine
	}

	const { userId } = extractAuth(request);
	if (userId !== undefined) {
		const playerId = String(userId);
		return json({ token: sign({ sub: playerId, kind: 'user' }, USER_TOKEN_SECONDS), playerId, kind: 'user' });
	}

	const existing = readGuestToken(body.guestToken);
	if (existing) {
		return json({ token: body.guestToken as string, playerId: existing, kind: 'guest' });
	}

	const playerId = `guest_${randomBytes(8).toString('hex')}`;
	return json({
		token: sign({ sub: playerId, kind: 'guest' }, GUEST_TOKEN_SECONDS),
		playerId,
		kind: 'guest'
	});
};
