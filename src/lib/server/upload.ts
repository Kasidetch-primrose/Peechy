import { PutObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { createHash, randomUUID } from 'node:crypto';
import { env } from '$env/dynamic/private';
import { r2 } from './r2';
import { imageDimensions } from './image-dimensions';
import {
	EXTENSION_BY_MIME,
	isAudioMime,
	isImageMime,
	sniffMime,
	type ImageMime,
	type SniffedMime
} from './media-sniff';

const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB
const MAX_AUDIO_BYTES = 10 * 1024 * 1024; // 10 MB

/** What an upload may be. */
export type UploadKind = 'image' | 'audio';

/** A file kind as stored in media.kind. */
export type UploadedMediaKind = 'image' | 'gif' | 'audio';

/** An upload refused because of the file itself (shown to the user: Thai wording). */
export class UploadError extends Error {}

export type UploadedFile = {
	key: string;
	url: string;
	mime: SniffedMime;
	kind: UploadedMediaKind;
	sizeBytes: number;
	sha256: string;
	width: number | null;
	height: number | null;
};

const FOLDER_BY_KIND: Record<UploadKind, string> = { image: 'game-images', audio: 'media-audio' };

/**
 * Stores an uploaded picture or sound file in R2. The type comes from the file's own bytes,
 * never from `file.type` (a file whose bytes are not an accepted format is refused).
 * `accept` lists what the caller takes; `folder` overrides the R2 folder.
 */
export async function uploadMedia(
	file: File,
	opts: { accept: readonly UploadKind[]; folder?: string }
): Promise<UploadedFile> {
	const acceptsAudio = opts.accept.includes('audio');
	const acceptsImage = opts.accept.includes('image');
	const maxBytes = acceptsAudio ? MAX_AUDIO_BYTES : MAX_IMAGE_BYTES;
	if (file.size === 0) throw new UploadError('ไฟล์ว่างเปล่า');
	if (file.size > maxBytes) {
		throw new UploadError(`ไฟล์ใหญ่เกินไป (สูงสุด ${maxBytes / 1024 / 1024} MB)`);
	}
	// WebM and MP4 hold video too: a file the browser calls a video is not taken as sound.
	if (file.type.startsWith('video/')) throw new UploadError('ยังไม่รองรับไฟล์วิดีโอ');

	if (!env.R2_BUCKET_NAME) throw new Error('R2_BUCKET_NAME is not set');
	if (!env.R2_PUBLIC_URL) throw new Error('R2_PUBLIC_URL is not set');

	const buffer = Buffer.from(await file.arrayBuffer());
	const mime = sniffMime(buffer);
	const ok = mime !== null && ((acceptsImage && isImageMime(mime)) || (acceptsAudio && isAudioMime(mime)));
	if (!ok || !mime) {
		const allowed = [acceptsImage && 'PNG, JPEG, WebP, GIF', acceptsAudio && 'MP3, M4A, AAC, WAV, WebM, OGG']
			.filter(Boolean)
			.join(' หรือ ');
		throw new UploadError(`ไม่รองรับไฟล์ชนิดนี้ (รองรับ ${allowed})`);
	}
	const audio = isAudioMime(mime);
	if (!audio && buffer.length > MAX_IMAGE_BYTES) throw new UploadError('รูปใหญ่เกินไป (สูงสุด 5 MB)');

	const folder = opts.folder ?? FOLDER_BY_KIND[audio ? 'audio' : 'image'];
	const key = `${folder}/${randomUUID()}.${EXTENSION_BY_MIME[mime]}`;

	await r2.send(
		new PutObjectCommand({
			Bucket: env.R2_BUCKET_NAME,
			Key: key,
			Body: buffer,
			ContentType: mime
		})
	);

	const size = audio ? null : imageDimensions(buffer);
	return {
		key,
		url: `${env.R2_PUBLIC_URL}/${key}`,
		mime,
		kind: audio ? 'audio' : mime === 'image/gif' ? 'gif' : 'image',
		sizeBytes: buffer.length,
		sha256: createHash('sha256').update(buffer).digest('hex'),
		width: size?.width ?? null,
		height: size?.height ?? null
	};
}

/** Stores a picture (PNG, JPEG, WebP or GIF, at most 5 MB) in R2. */
export async function uploadImage(
	file: File,
	folder = 'game-images'
): Promise<UploadedFile & { mime: ImageMime }> {
	return (await uploadMedia(file, { accept: ['image'], folder })) as UploadedFile & { mime: ImageMime };
}

export async function deleteImage(key: string): Promise<void> {
	if (!env.R2_BUCKET_NAME) throw new Error('R2_BUCKET_NAME is not set');

	await r2.send(
		new DeleteObjectCommand({
			Bucket: env.R2_BUCKET_NAME,
			Key: key
		})
	);
}

/** Maps a public URL produced by uploadImage/putObject back to its R2 key (null if it is not ours). */
export function keyFromPublicUrl(url: string): string | null {
	const base = env.R2_PUBLIC_URL;
	if (!base || !url.startsWith(`${base}/`)) return null;
	return url.slice(base.length + 1);
}

/** Stores raw bytes at an exact key (used for published artworks) and returns the public URL. */
export async function putObject(key: string, body: Buffer | string, contentType: string): Promise<string> {
	if (!env.R2_BUCKET_NAME) throw new Error('R2_BUCKET_NAME is not set');
	if (!env.R2_PUBLIC_URL) throw new Error('R2_PUBLIC_URL is not set');
	await r2.send(
		new PutObjectCommand({ Bucket: env.R2_BUCKET_NAME, Key: key, Body: body, ContentType: contentType })
	);
	return `${env.R2_PUBLIC_URL}/${key}`;
}
