/**
 * Tells what an uploaded file really is from its first bytes ("magic bytes"), so an upload is
 * never trusted on the browser's `file.type` or the file name alone.
 * Only the formats Peechy accepts are recognised; anything else is null.
 */

export const IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
export const AUDIO_MIMES = [
	'audio/mpeg',
	'audio/mp4',
	'audio/aac',
	'audio/wav',
	'audio/webm',
	'audio/ogg'
] as const;

export type ImageMime = (typeof IMAGE_MIMES)[number];
export type AudioMime = (typeof AUDIO_MIMES)[number];
export type SniffedMime = ImageMime | AudioMime;

/** File extension used for the R2 key of each accepted type. */
export const EXTENSION_BY_MIME: Record<SniffedMime, string> = {
	'image/png': 'png',
	'image/jpeg': 'jpg',
	'image/webp': 'webp',
	'image/gif': 'gif',
	'audio/mpeg': 'mp3',
	'audio/mp4': 'm4a',
	'audio/aac': 'aac',
	'audio/wav': 'wav',
	'audio/webm': 'webm',
	'audio/ogg': 'ogg'
};

export function isAudioMime(mime: string): mime is AudioMime {
	return (AUDIO_MIMES as readonly string[]).includes(mime);
}

export function isImageMime(mime: string): mime is ImageMime {
	return (IMAGE_MIMES as readonly string[]).includes(mime);
}

const ascii = (b: Uint8Array, start: number, end: number) =>
	b.length >= end ? String.fromCharCode(...b.subarray(start, end)) : '';

/** The file's real type, or null when it is not one Peechy accepts. */
export function sniffMime(b: Uint8Array): SniffedMime | null {
	if (b.length < 4) return null;

	// images
	if (b[0] === 0x89 && ascii(b, 1, 4) === 'PNG') return 'image/png';
	if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
	if (ascii(b, 0, 6) === 'GIF87a' || ascii(b, 0, 6) === 'GIF89a') return 'image/gif';
	if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP') return 'image/webp';

	// audio
	if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WAVE') return 'audio/wav';
	if (ascii(b, 0, 4) === 'OggS') return 'audio/ogg';
	if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'audio/webm'; // EBML (WebM/Matroska)
	if (ascii(b, 4, 8) === 'ftyp') return 'audio/mp4'; // ISO media (M4A, Safari recordings)
	if (ascii(b, 0, 3) === 'ID3') return 'audio/mpeg'; // MP3 with an ID3v2 tag
	if (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) {
		// MPEG frame sync: layer bits 00 = AAC in ADTS, anything else = MP3
		return (b[1] & 0x06) === 0 ? 'audio/aac' : 'audio/mpeg';
	}
	return null;
}
