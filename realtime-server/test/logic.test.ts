import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextEligibleIndex } from '../src/turnOrder.js';
import { pickNextImage, cleanImageText } from '../src/imagePool.js';
import { computeGuessScore, computeUploaderScore, hintPenalty } from '../src/scoring.js';
import { applyConfig, DEFAULT_CONFIG } from '../src/roomConfig.js';
import { withRoomLock } from '../src/roomLock.js';
import type { PoolImage } from '../src/types.js';

const queue = ['A', 'B', 'C', 'D'];
const notOwner = (owner: string) => (id: string) => id !== owner;

function image(id: string, uploaderId: string): PoolImage {
	return { id, uploaderId, url: '', answer: id, hints: [], status: 'pending', createdAt: 0 };
}

// ── Turn order ───────────────────────────────────────────────────────────────

test('first turn starts at the top of the queue, skipping the uploader', () => {
	assert.equal(nextEligibleIndex(queue, -1, notOwner('C')), 0);
	assert.equal(nextEligibleIndex(queue, -1, notOwner('A')), 1);
});

test("B's picture: B is skipped every time round", () => {
	const order: string[] = [];
	let index = -1;
	for (let i = 0; i < 6; i++) {
		index = nextEligibleIndex(queue, index, notOwner('B'))!;
		order.push(queue[index]);
	}
	assert.deepEqual(order, ['A', 'C', 'D', 'A', 'C', 'D']);
});

test('a new picture continues from the last player instead of restarting', () => {
	// C solved B's picture; next picture is C's → D plays next, then A, B.
	const c = queue.indexOf('C');
	const d = nextEligibleIndex(queue, c, notOwner('C'))!;
	const a = nextEligibleIndex(queue, d, notOwner('C'))!;
	const b = nextEligibleIndex(queue, a, notOwner('C'))!;
	assert.deepEqual([queue[d], queue[a], queue[b]], ['D', 'A', 'B']);
	assert.equal(nextEligibleIndex(queue, b, notOwner('C')), d);
});

test('disconnected players are skipped too', () => {
	const online = new Set(['A', 'D']);
	assert.equal(nextEligibleIndex(queue, 0, (id) => id !== 'B' && online.has(id)), 3);
});

test('the only eligible player keeps the turn', () => {
	assert.equal(nextEligibleIndex(['A', 'B'], 0, notOwner('B')), 0);
});

test('nobody eligible → null, no infinite loop', () => {
	assert.equal(nextEligibleIndex(['A'], 0, notOwner('A')), null);
	assert.equal(nextEligibleIndex([], -1, () => true), null);
});

// ── Picture choice ───────────────────────────────────────────────────────────

test('prefers a different uploader from the previous picture', () => {
	const pending = [image('a1', 'A'), image('a2', 'A'), image('b1', 'B')];
	for (let i = 0; i < 20; i++) {
		assert.equal(pickNextImage(pending, 'A')?.uploaderId, 'B');
	}
});

test("falls back to the previous uploader's pictures when nothing else is left", () => {
	assert.equal(pickNextImage([image('a1', 'A')], 'A')?.id, 'a1');
});

test('empty pool → null', () => {
	assert.equal(pickNextImage([], ''), null);
});

test('a big pile is spread out: no back-to-back A while B or C still have pictures', () => {
	for (let run = 0; run < 50; run++) {
		const pending = [
			image('a1', 'A'),
			image('a2', 'A'),
			image('a3', 'A'),
			image('a4', 'A'),
			image('a5', 'A'),
			image('b1', 'B'),
			image('c1', 'C')
		];
		const played: string[] = [];
		let previous = '';
		while (pending.length > 0) {
			const next = pickNextImage(pending, previous)!;
			pending.splice(pending.indexOf(next), 1);
			played.push(next.uploaderId);
			previous = next.uploaderId;
		}
		// 5 of A among 7: the best possible is A?A?A then AA.
		assert.deepEqual(played.slice(0, 5).filter((u) => u === 'A').length, 3);
		assert.equal(played[0], 'A');
		assert.equal(played[2], 'A');
		assert.equal(played[4], 'A');
	}
});

test('picture text is tidied and checked', () => {
	assert.deepEqual(cleanImageText({ answer: '  แมว ', hints: ['สัตว์', '', '  มีหนวด '] }), {
		answer: 'แมว',
		hints: ['สัตว์', 'มีหนวด']
	});
	// Pictures enter the pool before they get an answer.
	assert.deepEqual(cleanImageText({ answer: '   ' }), { answer: '', hints: [] });
	assert.ok('error' in cleanImageText({ answer: 'x', hints: ['1', '2', '3', '4', '5', '6'] }));
});

// ── Scores ───────────────────────────────────────────────────────────────────

test('guess score keeps the old formula', () => {
	assert.equal(computeGuessScore(10, 25), 60);
	assert.equal(computeGuessScore(0, 25), 100);
	assert.equal(hintPenalty(25), 4);
});

test('uploader score = 100 × R/T ÷ G when solved, 0 otherwise', () => {
	assert.equal(computeUploaderScore(true, 10, 25, 3), 13);
	assert.equal(computeUploaderScore(true, 20, 25, 3), 27);
	assert.equal(computeUploaderScore(true, 10, 25, 1), 40);
	assert.equal(computeUploaderScore(false, 15, 25, 3), 0);
	// Two players: guesser + uploader share exactly 100.
	assert.equal(computeGuessScore(15, 25) + computeUploaderScore(true, 15, 25, 1), 100);
});

// ── Config ───────────────────────────────────────────────────────────────────

test('config: valid patches apply, bad values are refused', () => {
	const result = applyConfig(DEFAULT_CONFIG, { gridSize: 4 });
	assert.ok('config' in result);
	assert.equal(result.config.gridSize, 4);
	assert.equal(result.config.maxReveal, 16); // the whole 4×4 board

	assert.equal(DEFAULT_CONFIG.maxReveal, 25);
	assert.ok('error' in applyConfig(DEFAULT_CONFIG, { gridSize: 7 }));
	assert.ok('error' in applyConfig(DEFAULT_CONFIG, { turnDurationSec: 20 }));
	assert.ok('error' in applyConfig(DEFAULT_CONFIG, { maxImagesPerPlayer: 0 }));

	// maxReveal from a client is ignored: it always follows the grid.
	const both = applyConfig(DEFAULT_CONFIG, { gridSize: 3, maxReveal: 5 });
	assert.ok('config' in both && both.config.maxReveal === 9);
});

// ── Room lock ────────────────────────────────────────────────────────────────

test('room lock runs one handler at a time, even when one throws', async () => {
	const log: string[] = [];
	const slow = (name: string, ms: number) => async () => {
		log.push(`${name}:start`);
		await new Promise((r) => setTimeout(r, ms));
		log.push(`${name}:end`);
	};
	const failing = withRoomLock('r', async () => {
		throw new Error('boom');
	});
	const a = withRoomLock('r', slow('a', 20));
	const b = withRoomLock('r', slow('b', 1));
	await assert.rejects(failing);
	await Promise.all([a, b]);
	assert.deepEqual(log, ['a:start', 'a:end', 'b:start', 'b:end']);
});
