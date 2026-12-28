import { io, type Socket } from 'socket.io-client';
import { env } from '$env/dynamic/public';
import { fetchRealtimeIdentity } from '$lib/utils/guest-identity';
import type {
	IMultiplayerPlayer,
	IMultiplayerRoom,
	IRoomConfig,
	IRoomSnapshot,
	IPoolImageInput,
	IPoolImagePatch
} from '$lib/data/interface/multiplayer';

export interface AckResponse {
	ok: boolean;
	message?: string;
	code?: string;
	selfId?: string;
	room?: IMultiplayerRoom;
	players?: IMultiplayerPlayer[];
	snapshot?: IRoomSnapshot;
}

export default class MultiplayerService {
	private static socket: Socket | null = null;

	/**
	 * `playerName` is display text only. Who this socket *is* comes from a token the web app
	 * signs (see fetchRealtimeIdentity), fetched again on every (re)connection so it never goes
	 * stale. The `_playerId` argument is kept for callers that already know their id; the server
	 * confirms the real one in its join/create acks.
	 */
	static connect(_playerId: string, playerName: string): Socket {
		// Reuse the existing socket whenever one exists — including while it's
		// still connecting — otherwise reactive callers (e.g. a Svelte $effect
		// that fires more than once) spin up a new underlying connection on
		// every call and exhaust the browser's connection pool.
		if (this.socket) return this.socket;

		const url = env.PUBLIC_SOCKET_URL || 'http://localhost:4001';
		this.socket = io(url, {
			auth: (cb) => {
				fetchRealtimeIdentity()
					.then((identity) => cb({ token: identity.token, playerName }))
					.catch(() => cb({ playerName }));
			},
			autoConnect: true,
			// Go straight to WebSocket: starting on HTTP polling and upgrading later makes the first
			// seconds in a room laggy. Networks that block WebSocket fall back to polling.
			transports: ['websocket', 'polling'],
			tryAllTransports: true,
			timeout: 10_000
		});
		// tryAllTransports covers a WebSocket that fails; one that just hangs ends in a timeout, so
		// start the next attempt with the other transport. (`active` is false when the server itself
		// refused us, e.g. a bad token: then the transport is fine.)
		const { socket } = this;
		socket.on('connect_error', () => {
			if (socket.active) socket.io.opts.transports = [...(socket.io.opts.transports ?? [])].reverse() as typeof socket.io.opts.transports;
		});
		return this.socket;
	}

	static getSocket(): Socket {
		if (!this.socket) throw new Error('Socket not connected — call MultiplayerService.connect() first');
		return this.socket;
	}

	static disconnect(): void {
		this.socket?.disconnect();
		this.socket = null;
	}

	private static ask(event: string, payload: unknown): Promise<AckResponse> {
		return new Promise((resolve) => {
			this.getSocket()
				.timeout(10_000)
				.emit(event, payload, (err: Error | null, res: AckResponse) => {
					resolve(err ? { ok: false, message: 'เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ ลองอีกครั้ง' } : res);
				});
		});
	}

	static createRoom(config: IRoomConfig): Promise<AckResponse> {
		return this.ask('room:create', { config });
	}

	static joinRoom(code: string): Promise<AckResponse> {
		return this.ask('room:join', { code });
	}

	static updateConfig(code: string, config: Partial<IRoomConfig>): Promise<AckResponse> {
		return this.ask('room:updateConfig', { code, config });
	}

	static leaveRoom(code: string): void {
		this.getSocket().emit('room:leave', { code });
	}

	static startGame(code: string): void {
		this.getSocket().emit('room:start', { code });
	}

	static setReady(code: string, ready: boolean): Promise<AckResponse> {
		return this.ask('room:ready', { code, ready });
	}

	static addPoolImage(code: string, image: IPoolImageInput): Promise<AckResponse> {
		return this.ask('pool:add', { code, ...image });
	}

	static updatePoolImage(
		code: string,
		imageId: string,
		patch: IPoolImagePatch
	): Promise<AckResponse> {
		return this.ask('pool:update', { code, imageId, ...patch });
	}

	static removePoolImage(code: string, imageId: string): Promise<AckResponse> {
		return this.ask('pool:remove', { code, imageId });
	}

	static revealTile(code: string, tileIndex: number): void {
		this.getSocket().emit('turn:revealTile', { code, tileIndex });
	}

	static submitGuess(code: string, guess: string): void {
		this.getSocket().emit('turn:submitGuess', { code, guess });
	}

	static useHint(code: string): void {
		this.getSocket().emit('turn:useHint', { code });
	}
}
