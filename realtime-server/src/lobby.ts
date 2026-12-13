import type { Server } from 'socket.io';
import { randomUUID } from 'node:crypto';
import * as rooms from './roomManager.js';
import { lockRoom, resumeAfterReconnect, snapshotFor } from './game.js';
import { applyConfig, DEFAULT_CONFIG } from './roomConfig.js';
import { cleanImageText, hasAnswer, isAllowedImageUrl, MAX_IMAGES_PER_ROOM } from './imagePool.js';
import { ownImage, poolCounts, poolSummary } from './view.js';
import type { Player, RoomConfig, RoomState } from './types.js';

// Creating, joining and setting up a pool-mode room, and the picture pool itself.
// Pictures can only be added, edited or removed while the room is in the lobby, and only
// by the player who uploaded them (taken from the socket's verified id, never the payload).
// A picture enters the pool the moment it is picked (answer still empty); the player then
// fills in answers and presses "พร้อม", which the host waits for before starting.

const MAX_PLAYERS = 12;

export type Ack = { ok: true; [key: string]: unknown } | { ok: false; message: string };

function fail(message: string): Ack {
	return { ok: false, message };
}

function newPlayer(id: string, name: string): Player {
	return { id, name, guessScore: 0, uploadScore: 0, connected: true, joinedAt: Date.now(), ready: false };
}

function configOf(room: RoomConfig): RoomConfig {
	return {
		turnDurationSec: room.turnDurationSec,
		gridSize: room.gridSize,
		maxReveal: room.maxReveal,
		maxImagesPerPlayer: room.maxImagesPerPlayer
	};
}

export async function createRoom(playerId: string, playerName: string, input: unknown): Promise<Ack> {
	const result = applyConfig(DEFAULT_CONFIG, input);
	if ('error' in result) return fail(result.error);

	let code = rooms.generateRoomCode();
	while (await rooms.roomExists(code)) code = rooms.generateRoomCode();

	await rooms.createRoom({ code, hostId: playerId, config: result.config });
	await rooms.setPlayer(code, newPlayer(playerId, playerName));
	return { ok: true, code };
}

/** Join, or rejoin after a refresh (allowed mid-game for players already in the room). */
export function joinRoom(io: Server, code: string, playerId: string, playerName: string): Promise<Ack> {
	return lockRoom(code, async () => {
		const room = await rooms.getRoom(code);
		if (!room) return fail('ไม่พบห้องนี้');

		const existing = await rooms.getPlayer(code, playerId);
		if (!existing) {
			if (room.status !== 'lobby') return fail('เกมเริ่มไปแล้ว ไม่สามารถเข้าร่วมได้');
			if ((await rooms.getAllPlayers(code)).length >= MAX_PLAYERS) return fail('ห้องเต็มแล้ว');
		}

		// A returning player keeps their name for the rest of the game.
		const player = existing
			? { ...existing, connected: true, disconnectedAt: undefined }
			: newPlayer(playerId, playerName);
		await rooms.setPlayer(code, player);
		io.to(code).emit('room:playerJoined', { player });
		if (existing) await resumeAfterReconnect(io, code, playerId);

		return { ok: true, selfId: playerId, snapshot: await snapshotFor(code, playerId) };
	});
}

export function updateConfig(io: Server, code: string, playerId: string, input: unknown): Promise<Ack> {
	return lockRoom(code, async () => {
		const room = await rooms.getRoom(code);
		if (!room) return fail('ไม่พบห้องนี้');
		if (room.hostId !== playerId) return fail('เฉพาะหัวห้องเท่านั้นที่ตั้งค่าห้องได้');
		if (room.status !== 'lobby') return fail('เปลี่ยนการตั้งค่าหลังเริ่มเกมไม่ได้');

		const result = applyConfig(configOf(room), input);
		if ('error' in result) return fail(result.error);

		const counts = poolCounts(await rooms.getImages(code));
		const most = Math.max(0, ...Object.values(counts));
		if (result.config.maxImagesPerPlayer < most) {
			return fail(`มีผู้เล่นอัปโหลดไว้แล้ว ${most} รูป ตั้งต่ำกว่านี้ไม่ได้`);
		}

		await rooms.updateRoom(code, result.config);
		io.to(code).emit('room:configChanged', { config: result.config });
		return { ok: true };
	});
}

// Tells the room how many pictures each player has, and the owner their own list.
async function announcePool(io: Server, code: string, ownerId: string) {
	const images = await rooms.getImages(code);
	io.to(code).emit('pool:counts', poolSummary(images));
	io.to(`player:${ownerId}`).emit('pool:mine', {
		code,
		images: images.filter((i) => i.uploaderId === ownerId).map(ownImage)
	});
}

async function lobbyMember(
	code: string,
	playerId: string
): Promise<{ room: RoomState; player: Player } | { error: string }> {
	const room = await rooms.getRoom(code);
	if (!room) return { error: 'ไม่พบห้องนี้' };
	if (room.status !== 'lobby') return { error: 'เกมเริ่มแล้ว แก้ไขกองรูปไม่ได้' };
	const player = await rooms.getPlayer(code, playerId);
	if (!player) return { error: 'คุณไม่ได้อยู่ในห้องนี้' };
	return { room, player };
}

async function setPlayerReady(io: Server, code: string, player: Player, ready: boolean) {
	if (!!player.ready === ready) return;
	await rooms.setPlayer(code, { ...player, ready });
	io.to(code).emit('room:playerReady', { playerId: player.id, ready });
}

/**
 * "พร้อม" / "ยกเลิกพร้อม". Being ready means "these are my pictures and answers", so it needs
 * an answer on every picture the player put in (having no pictures at all is fine).
 */
export function setReady(io: Server, code: string, playerId: string, ready: unknown): Promise<Ack> {
	return lockRoom(code, async () => {
		const member = await lobbyMember(code, playerId);
		if ('error' in member) return fail(member.error);
		if (ready === true) {
			const missing = (await rooms.getImages(code)).filter(
				(i) => i.uploaderId === playerId && !hasAnswer(i)
			).length;
			if (missing > 0) return fail(`ยังมีรูปที่ไม่ได้ใส่คำตอบ ${missing} รูป`);
		}
		await setPlayerReady(io, code, member.player, ready === true);
		return { ok: true };
	});
}

export function addImage(
	io: Server,
	code: string,
	playerId: string,
	input: { url?: unknown; answer?: unknown; hints?: unknown }
): Promise<Ack> {
	return lockRoom(code, async () => {
		const member = await lobbyMember(code, playerId);
		if ('error' in member) return fail(member.error);
		if (member.player.ready) return fail('กดยกเลิกพร้อมก่อน แล้วค่อยแก้ไขรูป');
		if (!isAllowedImageUrl(input.url)) return fail('ลิงก์รูปไม่ถูกต้อง');
		const text = cleanImageText(input);
		if ('error' in text) return fail(text.error);

		const images = await rooms.getImages(code);
		if (images.length >= MAX_IMAGES_PER_ROOM) return fail('กองกลางเต็มแล้ว');
		const mine = images.filter((i) => i.uploaderId === playerId).length;
		if (mine >= member.room.maxImagesPerPlayer) {
			return fail(`อัปโหลดได้ไม่เกิน ${member.room.maxImagesPerPlayer} รูปต่อคน`);
		}

		const image = {
			id: randomUUID(),
			uploaderId: playerId,
			url: input.url as string,
			answer: text.answer,
			hints: text.hints,
			status: 'pending' as const,
			createdAt: Date.now()
		};
		await rooms.setImage(code, image);
		await announcePool(io, code, playerId);
		return { ok: true, image: ownImage(image) };
	});
}

export function updateImage(
	io: Server,
	code: string,
	playerId: string,
	input: { imageId?: unknown; url?: unknown; answer?: unknown; hints?: unknown }
): Promise<Ack> {
	return lockRoom(code, async () => {
		const member = await lobbyMember(code, playerId);
		if ('error' in member) return fail(member.error);
		if (member.player.ready) return fail('กดยกเลิกพร้อมก่อน แล้วค่อยแก้ไขรูป');
		const image = await rooms.getImage(code, input.imageId as string);
		if (!image || image.uploaderId !== playerId) return fail('ไม่พบรูปนี้');

		// Each part is optional: swapping the picture keeps its answer, and vice versa.
		const next = { ...image };
		if (input.url !== undefined) {
			if (!isAllowedImageUrl(input.url)) return fail('ลิงก์รูปไม่ถูกต้อง');
			next.url = input.url;
		}
		if (input.answer !== undefined || input.hints !== undefined) {
			const text = cleanImageText({
				answer: input.answer ?? image.answer,
				hints: input.hints ?? image.hints
			});
			if ('error' in text) return fail(text.error);
			next.answer = text.answer;
			next.hints = text.hints;
		}

		await rooms.setImage(code, next);
		await announcePool(io, code, playerId);
		return { ok: true };
	});
}

export function removeImage(
	io: Server,
	code: string,
	playerId: string,
	imageId: unknown
): Promise<Ack> {
	return lockRoom(code, async () => {
		const member = await lobbyMember(code, playerId);
		if ('error' in member) return fail(member.error);
		if (member.player.ready) return fail('กดยกเลิกพร้อมก่อน แล้วค่อยแก้ไขรูป');
		const image = await rooms.getImage(code, imageId as string);
		if (!image || image.uploaderId !== playerId) return fail('ไม่พบรูปนี้');

		await rooms.removeImage(code, image.id);
		await announcePool(io, code, playerId);
		return { ok: true };
	});
}
