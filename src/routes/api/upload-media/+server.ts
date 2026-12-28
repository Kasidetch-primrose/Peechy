import { json } from '@sveltejs/kit';
import { uploadMedia, UploadError, type UploadedFile } from '$lib/server/upload';
import { extractAuth } from '$lib/server/request-auth';
import * as mediaLogic from '$lib/server/logic/media';
import type { MediaPurpose } from '$lib/server/db/MediaModel';
import type { RequestHandler } from './$types';

// What an upload from this endpoint can be for (avatars and artworks have their own endpoints).
const PURPOSES: readonly MediaPurpose[] = ['quiz', 'reveal', 'game-thumbnail', 'reference'];
// Purposes that only take pictures.
const IMAGE_ONLY: readonly MediaPurpose[] = ['game-thumbnail', 'reference'];
/** Longest sound file accepted (the browser measures it; a little slack for rounding). */
const MAX_AUDIO_MS = 2 * 60 * 1000;

/**
 * POST /api/upload-media — multipart: `file`, `purpose` (default 'quiz'), and for sound files
 * `durationMs` (measured in the browser; kept for display).
 * Takes pictures (PNG/JPEG/WebP/GIF ≤ 5 MB) and sound files (MP3/M4A/AAC/WAV/WebM/OGG ≤ 10 MB),
 * recognised from the file's bytes. Guests can upload too; only a logged-in user's file goes
 * into a library at once (a guest's gets its media row when the game is saved).
 * /api/upload-image stays as it was for the pages that use it.
 */
export const POST: RequestHandler = async ({ request }) => {
	let formData: FormData;
	try {
		formData = await request.formData();
	} catch {
		return json({ status: 'error', error: 'คำขอไม่ถูกต้อง' }, { status: 400 });
	}
	const file = formData.get('file');
	if (!(file instanceof File)) {
		return json({ status: 'error', error: 'ไม่พบไฟล์ที่อัปโหลด' }, { status: 400 });
	}

	const askedPurpose = formData.get('purpose');
	const purpose = PURPOSES.find((p) => p === askedPurpose) ?? 'quiz';

	// Checked before storing anything; only sound files send it.
	const rawDuration = Number(formData.get('durationMs'));
	const sentDuration =
		Number.isFinite(rawDuration) && rawDuration > 0 ? Math.round(rawDuration) : null;
	if (sentDuration !== null && sentDuration > MAX_AUDIO_MS + 1000) {
		return json({ status: 'error', error: 'ไฟล์เสียงยาวเกิน 2 นาที' }, { status: 400 });
	}

	let result: UploadedFile;
	try {
		result = await uploadMedia(file, {
			accept: IMAGE_ONLY.includes(purpose) ? ['image'] : ['image', 'audio']
		});
	} catch (e) {
		if (e instanceof UploadError)
			return json({ status: 'error', error: e.message }, { status: 400 });
		console.error('[api/upload-media] upload', e);
		return json({ status: 'error', error: 'อัปโหลดไม่สำเร็จ ลองใหม่อีกครั้ง' }, { status: 500 });
	}

	const durationMs = result.kind === 'audio' ? sentDuration : null;

	const { userId } = extractAuth(request);
	let mediaId: string | null = null;
	if (userId !== undefined) {
		try {
			mediaId = await mediaLogic.recordUpload(
				userId,
				{ ...result, durationMs, originalName: file.name },
				purpose
			);
		} catch (e) {
			console.error('[api/upload-media] media row', e);
		}
	}

	return json(
		{
			status: 'success',
			key: result.key,
			url: result.url,
			mediaId,
			kind: result.kind,
			mime: result.mime,
			sizeBytes: result.sizeBytes,
			durationMs,
			width: result.width,
			height: result.height
		},
		{ status: 201 }
	);
};
