import 'dotenv/config';
import { createServer } from 'http';
import { Server } from 'socket.io';
import * as game from './game.js';
import * as lobby from './lobby.js';
import * as draw from './draw.js';
import { cleanPlayerName, verifyRealtimeToken } from './auth.js';
import type { Stroke } from './types.js';

const PORT = Number(process.env.PORT ?? 4001);
// Comma-separated allowed origins. A `*` matches any run of characters except "/", so dev can
// write e.g. http://localhost:* or http://192.168.*:* instead of chasing whatever port Vite
// picked or the machine's current LAN address.
const CORS_ORIGINS = (process.env.CORS_ORIGIN ?? 'http://localhost:5173')
	.split(',')
	.map((origin) => origin.trim())
	.filter(Boolean);
const CORS_PATTERNS = CORS_ORIGINS.map(
	(origin) =>
		new RegExp(`^${origin.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')}$`)
);
function isAllowedOrigin(origin: string | undefined): boolean {
	// No Origin header = not a browser page (curl, server-to-server); tokens still apply.
	return !origin || CORS_PATTERNS.some((pattern) => pattern.test(origin));
}

// Private endpoint for the web app: redeem a publish ticket (one time) and get
// the frozen snapshot of the room. Guarded by a shared secret; everything else
// is Socket.IO's.
const INTERNAL_SECRET = process.env.INTERNAL_SECRET ?? '';
const httpServer = createServer((req, res) => {
	const match = /^\/internal\/publish-ticket\/([0-9a-f]{48})$/.exec(req.url ?? '');
	if (!match || req.method !== 'GET') {
		res.statusCode = 404;
		res.end();
		return;
	}
	if (!INTERNAL_SECRET || req.headers['x-internal-secret'] !== INTERNAL_SECRET) {
		res.statusCode = 403;
		res.end();
		return;
	}
	const snapshot = draw.redeemPublishTicket(match[1]);
	res.setHeader('Content-Type', 'application/json');
	if (!snapshot) {
		res.statusCode = 404;
		res.end(JSON.stringify({ error: 'ticket not found or expired' }));
		return;
	}
	res.end(JSON.stringify(snapshot));
});
const io = new Server(httpServer, {
	cors: { origin: (origin, callback) => callback(null, isAllowedOrigin(origin)) }
});

function err(socket: import('socket.io').Socket, code: string | undefined, message: string) {
	socket.emit('room:error', { code, message });
}

// Who a socket is comes only from the token the web app signed (POST /api/realtime/token);
// anything else in the handshake is display text.
io.use((socket, next) => {
	const identity = verifyRealtimeToken(socket.handshake.auth?.token);
	if (!identity) return next(new Error('unauthorized'));
	socket.data.playerId = identity.playerId;
	socket.data.playerName = cleanPlayerName(socket.handshake.auth?.playerName);
	next();
});

type AckFn = ((res: unknown) => void) | undefined;
const reply = (callback: unknown, res: unknown) => {
	if (typeof callback === 'function') (callback as (r: unknown) => void)(res);
};

io.on('connection', (socket) => {
	const playerId: string = socket.data.playerId;
	const playerName: string = socket.data.playerName;
	// Personal room so the server can privately target this player (e.g. their
	// own pictures in the pool) without leaking it to the rest of the room.
	socket.join(`player:${playerId}`);

	// Only sockets that actually joined a guess-game room may act on it.
	const inGameRoom = (code: unknown): code is string =>
		typeof code === 'string' && /^\d{5}$/.test(code) && socket.rooms.has(code);

	// ── Guess game (pool mode) ───────────────────────────────────────────
	socket.on('room:create', async (payload, callback: AckFn) => {
		try {
			const res = await lobby.createRoom(playerId, playerName, payload?.config);
			if (res.ok) socket.join(res.code as string);
			reply(callback, { ...res, selfId: playerId });
		} catch (e) {
			reply(callback, { ok: false, message: (e as Error).message });
		}
	});

	socket.on('room:join', async (payload, callback: AckFn) => {
		try {
			const code = String(payload?.code ?? '').trim();
			if (!/^\d{5}$/.test(code)) return reply(callback, { ok: false, message: 'ไม่พบห้องนี้' });
			const res = await lobby.joinRoom(io, code, playerId, playerName);
			if (res.ok) socket.join(code);
			reply(callback, res);
		} catch (e) {
			reply(callback, { ok: false, message: (e as Error).message });
		}
	});

	socket.on('room:leave', async (payload) => {
		const code = payload?.code;
		if (!inGameRoom(code)) return;
		socket.leave(code);
		await game.leaveRoom(io, code, playerId);
	});

	socket.on('room:updateConfig', async (payload, callback: AckFn) => {
		if (!inGameRoom(payload?.code)) return reply(callback, { ok: false, message: 'ไม่พบห้องนี้' });
		reply(callback, await lobby.updateConfig(io, payload.code, playerId, payload?.config).catch(failed));
	});

	socket.on('room:start', async (payload) => {
		const code = payload?.code;
		if (!inGameRoom(code)) return err(socket, code, 'ไม่พบห้องนี้');
		const problem = await game.startGame(io, code, playerId).catch((e) => (e as Error).message);
		if (problem) err(socket, code, problem);
	});

	socket.on('room:ready', async (payload, callback: AckFn) => {
		if (!inGameRoom(payload?.code)) return reply(callback, { ok: false, message: 'ไม่พบห้องนี้' });
		reply(callback, await lobby.setReady(io, payload.code, playerId, payload?.ready).catch(failed));
	});

	socket.on('pool:add', async (payload, callback: AckFn) => {
		if (!inGameRoom(payload?.code)) return reply(callback, { ok: false, message: 'ไม่พบห้องนี้' });
		reply(callback, await lobby.addImage(io, payload.code, playerId, payload).catch(failed));
	});

	socket.on('pool:update', async (payload, callback: AckFn) => {
		if (!inGameRoom(payload?.code)) return reply(callback, { ok: false, message: 'ไม่พบห้องนี้' });
		reply(callback, await lobby.updateImage(io, payload.code, playerId, payload).catch(failed));
	});

	socket.on('pool:remove', async (payload, callback: AckFn) => {
		if (!inGameRoom(payload?.code)) return reply(callback, { ok: false, message: 'ไม่พบห้องนี้' });
		reply(callback, await lobby.removeImage(io, payload.code, playerId, payload?.imageId).catch(failed));
	});

	socket.on('turn:revealTile', async (payload) => {
		if (!inGameRoom(payload?.code)) return;
		await game.revealTile(io, payload.code, playerId, payload?.tileIndex);
	});

	socket.on('turn:submitGuess', async (payload) => {
		if (!inGameRoom(payload?.code)) return;
		await game.submitGuess(io, payload.code, playerId, payload?.guess);
	});

	socket.on('turn:useHint', async (payload) => {
		if (!inGameRoom(payload?.code)) return;
		await game.useHint(io, payload.code, playerId);
	});

	// ── Draw Together ────────────────────────────────────────────────────
	socket.on('draw:room:create', async (payload, callback) => {
		try {
			const { code } = await draw.createRoom(playerId, payload?.ratio);
			socket.join(`draw:${code}`);
			callback?.({ ok: true, code, selfId: playerId });
		} catch (e) {
			callback?.({ ok: false, message: (e as Error).message });
		}
	});

	socket.on('draw:room:join', async (payload, callback) => {
		try {
			const code = String(payload?.code ?? '').trim().toUpperCase();
			const result = await draw.joinRoom(code, playerId, playerName);
			if (!result) return callback?.({ ok: false, message: 'ไม่พบห้องนี้' });

			socket.join(`draw:${code}`);
			const player = result.players.find((p) => p.id === playerId);
			if (player) io.to(`draw:${code}`).emit('draw:room:playerJoined', { player });
			callback?.({
				ok: true,
				selfId: playerId,
				room: result.room,
				players: result.players,
				strokes: result.strokes,
				references: result.references,
				referenceControllers: result.referenceControllers
			});
		} catch (e) {
			callback?.({ ok: false, message: (e as Error).message });
		}
	});

	socket.on('draw:room:leave', async ({ code }) => {
		await draw.leaveRoom(io, code, playerId);
		socket.leave(`draw:${code}`);
	});

	// Only sockets that actually joined a draw room may act on it.
	const inDrawRoom = (code: string) => socket.rooms.has(`draw:${code}`);

	socket.on(
		'draw:stroke:start',
		({ code, stroke }: { code: string; stroke: Stroke }, ack?: (res: { seq: number }) => void) => {
			if (!inDrawRoom(code)) return;
			// Stamp the author from the socket — per-player undo relies on this
			// being trustworthy, so never take playerId from the payload.
			const stamped: Stroke = { ...stroke, playerId };
			const seq = draw.startStroke(code, stamped); // also sets stamped.seq, overriding anything the client sent
			socket.to(`draw:${code}`).emit('draw:stroke:start', { stroke: stamped });
			// The sender already drew it locally; it only needs to learn its place in the room's order.
			if (typeof ack === 'function') ack({ seq });
		}
	);

	socket.on(
		'draw:stroke:points',
		({ code, strokeId, points }: { code: string; strokeId: string; points: Stroke['points'] }) => {
			if (!inDrawRoom(code)) return;
			draw.appendPoints(code, strokeId, playerId, points);
			socket.to(`draw:${code}`).emit('draw:stroke:points', { strokeId, points });
		}
	);

	socket.on('draw:stroke:end', ({ code, strokeId }: { code: string; strokeId: string }) => {
		if (!inDrawRoom(code)) return;
		socket.to(`draw:${code}`).emit('draw:stroke:end', { strokeId });
	});

	// Shared trace images / layers (see draw.ts). Position and size are relayed
	// live to the others while someone holds an image; everything else is
	// broadcast to all as the full (small) layer stack.
	socket.on(
		'draw:ref:add',
		async ({ code, url, aspect, name }: { code: string; url: unknown; aspect: unknown; name: unknown }) => {
			if (!inDrawRoom(code)) return;
			await draw.addReference(io, code, playerId, playerName, { url, aspect, name });
		}
	);

	socket.on(
		'draw:ref:patch',
		async ({
			code,
			id,
			patch
		}: {
			code: string;
			id: unknown;
			patch: { opacity?: unknown; locked?: unknown; rotation?: unknown };
		}) => {
			if (!inDrawRoom(code)) return;
			await draw.patchReference(io, code, playerId, id, patch ?? {});
		}
	);

	// Owner-only: make some/all of their images public or private in one go.
	socket.on(
		'draw:ref:visibility',
		async ({ code, ids, isPublic }: { code: string; ids: unknown; isPublic: unknown }) => {
			if (!inDrawRoom(code)) return;
			await draw.setReferencesVisibility(io, code, playerId, ids, isPublic);
		}
	);

	socket.on(
		'draw:ref:reorder',
		async ({ code, id, direction }: { code: string; id: unknown; direction: unknown }) => {
			if (!inDrawRoom(code)) return;
			await draw.reorderReference(io, code, playerId, id, direction);
		}
	);

	socket.on('draw:ref:grab', async ({ code, id }: { code: string; id: unknown }) => {
		if (!inDrawRoom(code)) return;
		await draw.grabReference(io, code, playerId, playerName, id);
	});

	socket.on(
		'draw:ref:move',
		({
			code,
			id,
			x,
			y,
			width,
			rotation,
			crop
		}: {
			code: string;
			id: unknown;
			x: unknown;
			y: unknown;
			width: unknown;
			rotation: unknown;
			crop?: unknown;
		}) => {
			if (!inDrawRoom(code)) return;
			const reference = draw.moveReference(code, playerId, { id, x, y, width, rotation, crop });
			if (reference) {
				// A private image is only ever relayed to its owner (their other tabs).
				const audience =
					reference.isPublic || reference.ownerId === '' ? `draw:${code}` : `player:${reference.ownerId}`;
				socket
					.to(audience)
					.emit('draw:ref:moved', {
						id: reference.id,
						x: reference.x,
						y: reference.y,
						width: reference.width,
						rotation: reference.rotation,
						crop: reference.crop
					});
			}
		}
	);

	socket.on('draw:ref:release', async ({ code, id }: { code: string; id: unknown }) => {
		if (!inDrawRoom(code)) return;
		await draw.releaseReference(io, code, playerId, id);
	});

	socket.on('draw:ref:delete', async ({ code, id }: { code: string; id: unknown }) => {
		if (!inDrawRoom(code)) return;
		await draw.deleteReference(io, code, playerId, id);
	});

	// Clearing the canvas is a room vote (see draw.ts); there is no direct clear.
	socket.on('draw:clear:request', async ({ code }: { code: string }) => {
		if (!inDrawRoom(code)) return;
		await draw.requestClear(io, code, playerId);
	});

	socket.on('draw:clear:respond', ({ code, approve }: { code: string; approve: boolean }) => {
		if (!inDrawRoom(code)) return;
		draw.respondClear(io, code, playerId, approve === true);
	});

	socket.on('draw:clear:cancel', ({ code }: { code: string }) => {
		if (!inDrawRoom(code)) return;
		draw.cancelClear(io, code, playerId);
	});

	// Publishing to the gallery is a room vote too (see draw.ts).
	socket.on('draw:publish:request', async ({ code, meta }: { code: string; meta: unknown }) => {
		if (!inDrawRoom(code)) return;
		await draw.requestPublish(io, code, playerId, socket.id, meta);
	});

	socket.on('draw:publish:respond', async ({ code, approve }: { code: string; approve: boolean }) => {
		if (!inDrawRoom(code)) return;
		await draw.respondPublish(io, code, playerId, approve === true);
	});

	socket.on('draw:publish:cancel', async ({ code }: { code: string }) => {
		if (!inDrawRoom(code)) return;
		await draw.cancelPublish(io, code, playerId);
	});

	// The requester reports the finished artwork so everyone gets the link.
	socket.on(
		'draw:publish:done',
		({ code, artworkId, title }: { code: string; artworkId: unknown; title: unknown }) => {
			if (!inDrawRoom(code)) return;
			draw.announcePublished(io, code, playerId, artworkId, title);
		}
	);

	socket.on('draw:undo', ({ code }: { code: string }) => {
		if (!inDrawRoom(code)) return;
		const strokeId = draw.undoLastStroke(code, playerId);
		if (strokeId) io.to(`draw:${code}`).emit('draw:undone', { strokeId });
	});

	// 'disconnecting', not 'disconnect': by the time 'disconnect' fires Socket.IO
	// has already removed the socket from every room, so socket.rooms is empty.
	// Snapshot it — the loop awaits and the set is emptied right after this event.
	socket.on('disconnecting', async () => {
		for (const room of [...socket.rooms]) {
			if (room === socket.id || room === `player:${playerId}`) continue;
			if (room.startsWith('draw:')) {
				await draw.handleDisconnect(io, room.slice('draw:'.length), playerId);
			} else {
				// Another tab of the same player is still in the room: they haven't left.
				const others = await io.in(room).fetchSockets();
				if (others.some((s) => s.id !== socket.id && s.data.playerId === playerId)) continue;
				await game.handleDisconnect(io, room, playerId);
			}
		}
	});
});

// Heartbeat: every few seconds tell each occupied drawing room what its stroke list should
// look like. A client whose own list differs (a missed event, a bug) re-syncs by itself.
setInterval(() => {
	for (const code of draw.activeDrawRoomCodes()) {
		const occupants = io.sockets.adapter.rooms.get(`draw:${code}`);
		if (occupants && occupants.size > 0) io.to(`draw:${code}`).emit('draw:sync', draw.syncSnapshot(code));
	}
}, 8_000);

function failed(e: unknown) {
	console.error('[realtime]', e);
	return { ok: false, message: 'เกิดข้อผิดพลาด ลองอีกครั้ง' };
}

httpServer.listen(PORT, () => {
	console.log(`[peechy-realtime] listening on :${PORT}`);
});
