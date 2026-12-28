// Bucket fill for the Draw Together canvas.
//
// Every player's browser runs this on an identical canvas and must get identical pixels, so
// treat any change to the result (not just the speed) as a change to the drawing itself.
//
// Pixels are compared as if composited over the white paper, so transparent canvas, erased
// areas and white ink all count as "paper".
//  1. Pixels close enough to the clicked colour are "open".
//  2. The open area is shrunk by GAP_CLOSE so near-touching lines act as a wall, and the fill
//     spreads from the click through that shrunken ("tight") area only.
//  3. The result is grown back by GAP_CLOSE (inside the open area) to meet the lines again.
//  4. The colour goes UNDER the existing ink, so the soft edge of a line blends with the new
//     colour instead of being wiped out.
//
// Rows are read and classified only when the fill reaches them, and only the filled box is
// written back, so a small fill costs a small amount of work.

// Max per-channel difference (0-255), as seen over white paper, from the clicked pixel that
// still counts as "the same area".
const FILL_TOLERANCE = 64;
// Lines this close (in pixels) count as touching while the fill spreads, so a hairline gap in
// an outline doesn't let the colour run out over the whole paper.
const GAP_CLOSE = 2; // shrinkRow() is written for exactly this radius
// Rows fetched from the canvas at a time.
const BAND = 64;

function hexToRgb(hex: string): [number, number, number] {
	const value = parseInt(hex.replace('#', '').slice(0, 6), 16);
	return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

// The masks below hold one byte (0 or 1) per pixel, and are also viewed as 32-bit words so four
// pixels are handled at a time (byte 0 of a word is the leftmost pixel: every browser runs
// little-endian). This needs a canvas width that is a multiple of 4.
const ONES = 0x01010101;

// One row, words [from, to): dst = 1 where any src pixel within `r` (1 or 2) sideways is 1.
function growRow(src: Uint32Array, dst: Uint32Array, from: number, to: number, r: 1 | 2) {
	let prev = 0;
	let cur = src[from];
	for (let i = from; i < to; i++) {
		const after = i + 1 < to ? src[i + 1] : 0;
		let v = cur | (cur << 8) | (cur >>> 8) | (prev >>> 24) | (after << 24);
		if (r === 2) v |= (cur << 16) | (cur >>> 16) | (prev >>> 16) | (after << 16);
		dst[i] = v;
		prev = cur;
		cur = after;
	}
}

// One row: dst = 1 where every src pixel within 2 sideways is 1 (past the edge counts as 1).
function shrinkRow(src: Uint32Array, dst: Uint32Array, from: number, to: number) {
	let prev = ONES;
	let cur = src[from];
	for (let i = from; i < to; i++) {
		const after = i + 1 < to ? src[i + 1] : ONES;
		dst[i] =
			cur &
			((cur << 8) | (prev >>> 24)) &
			((cur >>> 8) | (after << 24)) &
			((cur << 16) | (prev >>> 16)) &
			((cur >>> 16) | (after << 16));
		prev = cur;
		cur = after;
	}
}

// dst = 1 wherever any src pixel in the surrounding square (radius `r`) is 1, for rows
// [y0, y1) and the words [wx0, wx1) of each row. Nothing outside that box may be set.
function grow(
	src: Uint32Array,
	dst: Uint32Array,
	scratch: Uint32Array,
	wordsPerRow: number,
	wx0: number,
	wx1: number,
	y0: number,
	y1: number,
	r: 1 | 2
) {
	for (let y = y0; y < y1; y++) growRow(src, scratch, y * wordsPerRow + wx0, y * wordsPerRow + wx1, r);
	for (let y = y0; y < y1; y++) {
		const row = y * wordsPerRow;
		for (let i = row + wx0; i < row + wx1; i++) dst[i] = scratch[i];
		for (let k = Math.max(y0, y - r); k <= Math.min(y1 - 1, y + r); k++) {
			if (k === y) continue;
			const shift = (k - y) * wordsPerRow;
			for (let i = row + wx0; i < row + wx1; i++) dst[i] |= scratch[i + shift];
		}
	}
}

// Working memory, reused between fills (several MB: too much to allocate every time).
interface Buffers {
	n: number;
	pixels: Uint8ClampedArray;
	words: Uint32Array; // the same bytes, one number per pixel
	open: Uint8Array;
	tight: Uint8Array;
	region: Uint8Array;
	painted: Uint8Array;
	next: Uint8Array;
	// The masks again, as words.
	open4: Uint32Array;
	shrunk4: Uint32Array; // open, eroded along rows only
	tight4: Uint32Array;
	region4: Uint32Array;
	painted4: Uint32Array;
	next4: Uint32Array;
	scratch4: Uint32Array;
}
let buffers: Buffers | null = null;

function getBuffers(n: number): Buffers {
	if (buffers?.n === n) return buffers;
	const bytes = new ArrayBuffer(n * 4);
	const mask = () => new Uint8Array(n);
	const asWords = (m: Uint8Array) => new Uint32Array(m.buffer);
	const [open, shrunk, tight, region, painted, next, scratch] = Array.from({ length: 7 }, mask);
	buffers = {
		n,
		pixels: new Uint8ClampedArray(bytes),
		words: new Uint32Array(bytes),
		open,
		tight,
		region,
		painted,
		next,
		open4: asWords(open),
		shrunk4: asWords(shrunk),
		tight4: asWords(tight),
		region4: asWords(region),
		painted4: asWords(painted),
		next4: asWords(next),
		scratch4: asWords(scratch)
	};
	return buffers;
}

export interface FillRect {
	x0: number;
	y0: number;
	x1: number;
	y1: number;
}

/** Fills from (x, y). Returns the box that changed, or null if there was nothing to do. */
export function floodFill(
	ctx: CanvasRenderingContext2D,
	w: number,
	h: number,
	x: number,
	y: number,
	color: string
): FillRect | null {
	const startX = Math.floor(x);
	const startY = Math.floor(y);
	if (startX < 0 || startY < 0 || startX >= w || startY >= h) return null;

	if (w % 4 !== 0) throw new Error('floodFill needs a canvas width that is a multiple of 4');
	const wpr = w / 4; // mask words per row
	const { pixels: data, words, open, tight, region, painted, next, ...b } = getBuffers(w * h);
	const [fillR, fillG, fillB] = hexToRgb(color);

	const bandLoaded = new Uint8Array(Math.ceil(h / BAND));
	const loadRow = (row: number) => {
		const band = Math.floor(row / BAND);
		if (bandLoaded[band]) return;
		bandLoaded[band] = 1;
		const top = band * BAND;
		data.set(ctx.getImageData(0, top, w, Math.min(BAND, h - top)).data, top * w * 4);
	};

	loadRow(startY);
	const seedIndex = startY * w + startX;
	const si = seedIndex * 4;
	const seedAlpha = data[si + 3] / 255;
	const seedR = data[si] * seedAlpha + 255 * (1 - seedAlpha);
	const seedG = data[si + 1] * seedAlpha + 255 * (1 - seedAlpha);
	const seedB = data[si + 2] * seedAlpha + 255 * (1 - seedAlpha);
	if (
		Math.abs(seedR - fillR) < 8 &&
		Math.abs(seedG - fillG) < 8 &&
		Math.abs(seedB - fillB) < 8
	) {
		return null; // already that colour
	}

	// Which rows of open / shrunk / tight are ready.
	const openReady = new Uint8Array(h);
	const shrunkReady = new Uint8Array(h);
	const tightReady = new Uint8Array(h);

	const readyOpen = (row: number) => {
		if (openReady[row]) return;
		openReady[row] = 1;
		loadRow(row);
		const from = row * w;
		region.fill(0, from, from + w);
		let lastWord = -1;
		let lastOpen = 0;
		for (let p = from; p < from + w; p++) {
			if ((p & 3) === 0) {
				// Four more of the same colour?
				while (
					p < from + w &&
					words[p] === lastWord &&
					words[p + 1] === lastWord &&
					words[p + 2] === lastWord &&
					words[p + 3] === lastWord
				) {
					b.open4[p >> 2] = lastOpen ? ONES : 0;
					p += 4;
				}
				if (p >= from + w) break;
			}
			// Neighbouring pixels are mostly identical: reuse the answer.
			if (words[p] !== lastWord) {
				lastWord = words[p];
				const i = p * 4;
				const a = data[i + 3] / 255;
				const paper = 255 * (1 - a);
				lastOpen =
					Math.abs(data[i] * a + paper - seedR) <= FILL_TOLERANCE &&
					Math.abs(data[i + 1] * a + paper - seedG) <= FILL_TOLERANCE &&
					Math.abs(data[i + 2] * a + paper - seedB) <= FILL_TOLERANCE
						? 1
						: 0;
			}
			open[p] = lastOpen;
		}
	};

	const readyShrunk = (row: number) => {
		if (shrunkReady[row]) return;
		shrunkReady[row] = 1;
		readyOpen(row);
		shrinkRow(b.open4, b.shrunk4, row * wpr, (row + 1) * wpr);
	};

	const readyTight = (row: number) => {
		if (tightReady[row]) return;
		tightReady[row] = 1;
		const top = Math.max(0, row - GAP_CLOSE);
		const bottom = Math.min(h - 1, row + GAP_CLOSE);
		const from = row * wpr;
		b.tight4.fill(ONES, from, from + wpr);
		for (let r = top; r <= bottom; r++) {
			readyShrunk(r);
			const shift = (r - row) * wpr;
			for (let i = from; i < from + wpr; i++) b.tight4[i] &= b.shrunk4[i + shift];
		}
	};

	// Clicked right beside a line? Then there is no "tight" area under the cursor: spread normally.
	readyTight(startY);
	const useTight = tight[seedIndex] === 1;
	const mask = useTight ? tight : open;
	const mask4 = useTight ? b.tight4 : b.open4;
	const region4 = b.region4;
	const ready = useTight ? readyTight : readyOpen;

	let minX = startX;
	let maxX = startX;
	let minY = startY;
	let maxY = startY;
	const stack: number[] = [startX, startY];
	while (stack.length > 0) {
		const cy = stack.pop()!;
		let cx = stack.pop()!;
		const row = cy * w;
		if (!mask[row + cx] || region[row + cx]) continue;
		while (cx > 0 && mask[row + cx - 1] && !region[row + cx - 1]) cx--;
		if (cx < minX) minX = cx;
		if (cy < minY) minY = cy;
		if (cy > maxY) maxY = cy;
		const hasUp = cy > 0;
		const hasDown = cy < h - 1;
		if (hasUp) ready(cy - 1);
		if (hasDown) ready(cy + 1);
		let spanUp = false;
		let spanDown = false;
		while (cx < w && mask[row + cx] && !region[row + cx]) {
			// Open space: take four pixels at once while nothing changes in the rows next to us.
			if ((cx & 3) === 0) {
				let i = (row + cx) >> 2;
				const end = (row + w) >> 2;
				const up = spanUp ? ONES : 0;
				const down = spanDown ? ONES : 0;
				while (
					i < end &&
					mask4[i] === ONES &&
					region4[i] === 0 &&
					(!hasUp || (mask4[i - wpr] & ~region4[i - wpr]) === up) &&
					(!hasDown || (mask4[i + wpr] & ~region4[i + wpr]) === down)
				) {
					region4[i++] = ONES;
				}
				const skipped = i * 4 - row;
				if (skipped > cx) {
					cx = skipped;
					continue;
				}
			}
			region[row + cx] = 1;
			if (hasUp) {
				const free = mask[row - w + cx] === 1 && region[row - w + cx] === 0;
				if (free && !spanUp) stack.push(cx, cy - 1);
				spanUp = free;
			}
			if (hasDown) {
				const free = mask[row + w + cx] === 1 && region[row + w + cx] === 0;
				if (free && !spanDown) stack.push(cx, cy + 1);
				spanDown = free;
			}
			cx++;
		}
		if (cx - 1 > maxX) maxX = cx - 1;
	}

	// Everything below stays inside the filled box plus what growing it can reach.
	const pad = GAP_CLOSE + 1;
	const x0 = Math.max(0, minX - pad);
	const y0 = Math.max(0, minY - pad);
	const x1 = Math.min(w, maxX + 1 + pad);
	const y1 = Math.min(h, maxY + 1 + pad);
	const bw = x1 - x0;
	const bh = y1 - y0;
	const wx0 = x0 >> 2;
	const wx1 = (x1 + 3) >> 2;
	for (let row = y0; row < y1; row++) readyOpen(row);

	let result = region;
	let result4 = b.region4;
	if (useTight) {
		grow(b.region4, b.painted4, b.scratch4, wpr, wx0, wx1, y0, y1, GAP_CLOSE);
		for (let row = y0; row < y1; row++) {
			for (let i = row * wpr + wx0; i < row * wpr + wx1; i++) b.painted4[i] &= b.open4[i];
		}
		result = painted;
		result4 = b.painted4;
	}

	// The pixels touching the painted area: the soft edge of a line that is too dark to count
	// as "open" but still part transparent would otherwise show a pale halo of bare paper.
	grow(result4, b.next4, b.scratch4, wpr, wx0, wx1, y0, y1, 1);

	const out = new ImageData(bw, bh);
	const outWords = new Uint32Array(out.data.buffer);
	const fillWord = ((255 << 24) | (fillB << 16) | (fillG << 8) | fillR) >>> 0;
	for (let row = y0; row < y1; row++) {
		const outFrom = (row - y0) * bw - (row * w + x0);
		for (let p = row * w + x0, end = p + bw; p < end; p++) {
			// Four bare-paper pixels inside the filled area: the common case.
			while (
				(p & 3) === 0 &&
				p + 4 <= end &&
				result4[p >> 2] === ONES &&
				(words[p] | words[p + 1] | words[p + 2] | words[p + 3]) === 0
			) {
				const o = outFrom + p;
				outWords[o] = outWords[o + 1] = outWords[o + 2] = outWords[o + 3] = fillWord;
				p += 4;
			}
			if (p >= end) break;
			let word = words[p];
			if (next[p]) {
				// (`next` contains all of `result`)
				const alpha = word >>> 24;
				if (alpha > 0 && alpha < 255) {
					// part-transparent = the soft edge of some ink: keep it, put the colour behind it
					const i = p * 4;
					const k = alpha / 255;
					data[i] = data[i] * k + fillR * (1 - k);
					data[i + 1] = data[i + 1] * k + fillG * (1 - k);
					data[i + 2] = data[i + 2] * k + fillB * (1 - k);
					data[i + 3] = 255;
					word = words[p];
				} else if (result[p]) {
					word = fillWord;
				}
			}
			outWords[outFrom + p] = word;
		}
	}
	ctx.putImageData(out, x0, y0);
	return { x0, y0, x1, y1 };
}
