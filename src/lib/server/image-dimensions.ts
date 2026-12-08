/**
 * Reads the pixel size of a PNG, JPEG, WebP or GIF file from its header, without decoding it.
 * Returns null when the format is not recognised or the header is cut short; callers treat
 * the size as unknown then (the library measures the picture in the browser instead).
 */
export function imageDimensions(buf: Buffer): { width: number; height: number } | null {
	try {
		return png(buf) ?? jpeg(buf) ?? webp(buf) ?? gif(buf);
	} catch {
		return null;
	}
}

function valid(width: number, height: number) {
	return width > 0 && height > 0 ? { width, height } : null;
}

// PNG: 8-byte signature, then the IHDR chunk whose data starts with width and height.
function png(b: Buffer) {
	if (b.length < 24 || b.readUInt32BE(0) !== 0x89504e47 || b.toString('ascii', 12, 16) !== 'IHDR') return null;
	return valid(b.readUInt32BE(16), b.readUInt32BE(20));
}

// JPEG: walk the marker segments to the first start-of-frame (SOF0..SOF15 except DHT/JPG/DAC).
function jpeg(b: Buffer) {
	if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
	let i = 2;
	while (i + 9 < b.length) {
		if (b[i] !== 0xff) return null;
		const marker = b[i + 1];
		if (marker === 0xff) {
			i++; // fill byte
			continue;
		}
		if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
			i += 2; // markers without a length
			continue;
		}
		const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
		if (isSof) return valid(b.readUInt16BE(i + 7), b.readUInt16BE(i + 5));
		i += 2 + b.readUInt16BE(i + 2);
	}
	return null;
}

// WebP: RIFF container with a VP8 (lossy), VP8L (lossless) or VP8X (extended) first chunk.
function webp(b: Buffer) {
	if (b.length < 30 || b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WEBP') return null;
	const chunk = b.toString('ascii', 12, 16);
	if (chunk === 'VP8 ') return valid(b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff);
	if (chunk === 'VP8L') {
		const bits = b.readUInt32LE(21);
		return valid((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1);
	}
	if (chunk === 'VP8X') return valid(b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1);
	return null;
}

// GIF: "GIF87a"/"GIF89a" signature, then the logical screen width and height (little-endian).
function gif(b: Buffer) {
	if (b.length < 10) return null;
	const sig = b.toString('ascii', 0, 6);
	if (sig !== 'GIF87a' && sig !== 'GIF89a') return null;
	return valid(b.readUInt16LE(6), b.readUInt16LE(8));
}
