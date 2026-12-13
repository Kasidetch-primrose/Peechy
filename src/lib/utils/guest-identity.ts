import { authFetch } from '$lib/data/stores/authUser';

const GUEST_TOKEN_KEY = 'peechy_guest_token';
const GUEST_NAME_KEY = 'peechy_guest_name';
const LEGACY_GUEST_ID_KEY = 'peechy_guest_id'; // client-made ids from before tokens; no longer trusted

export interface PlayerIdentity {
	id: string;
	name: string;
}

export interface RealtimeIdentity {
	token: string;
	playerId: string;
	kind: 'user' | 'guest';
}

/**
 * Asks the web app for the token the realtime server checks on connect
 * (POST /api/realtime/token). Logged-in users get one for their user id;
 * guests get a server-made "guest_…" id, and the token proving it is kept in
 * localStorage so the same browser stays the same guest (and can rejoin a room
 * after a refresh). The realtime server excludes "guest_" ids from the
 * multiplayer_results write at game end.
 */
export async function fetchRealtimeIdentity(): Promise<RealtimeIdentity> {
	const stored = typeof localStorage === 'undefined' ? null : localStorage.getItem(GUEST_TOKEN_KEY);
	const res = await authFetch('/api/realtime/token', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ guestToken: stored })
	});
	if (!res.ok) throw new Error('ยืนยันตัวตนไม่สำเร็จ');
	const identity: RealtimeIdentity = await res.json();
	if (identity.kind === 'guest' && typeof localStorage !== 'undefined') {
		localStorage.setItem(GUEST_TOKEN_KEY, identity.token);
		localStorage.removeItem(LEGACY_GUEST_ID_KEY);
	}
	return identity;
}

/** This browser's guest id, as the server issued it. */
export async function getGuestId(): Promise<string> {
	return (await fetchRealtimeIdentity()).playerId;
}

/**
 * Last nickname a guest typed — prefills the prompt. The lobby skips the prompt with it only
 * when the same tab refreshes inside the room it already joined.
 */
export function getSavedGuestName(): string {
	if (typeof localStorage === 'undefined') return '';
	return localStorage.getItem(GUEST_NAME_KEY) ?? '';
}

export function saveGuestName(name: string): void {
	if (typeof localStorage === 'undefined') return;
	localStorage.setItem(GUEST_NAME_KEY, name.trim());
}
