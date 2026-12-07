import { json } from '@sveltejs/kit';
import { uploadImage } from '$lib/server/upload';
import { extractAuth } from '$lib/server/request-auth';
import * as mediaLogic from '$lib/server/logic/media';
import type { MediaPurpose } from '$lib/server/db/MediaModel';
import type { RequestHandler } from './$types';

// What an upload from this endpoint can be for (avatars and artworks have their own endpoints).
const PURPOSES: readonly MediaPurpose[] = ['reveal', 'game-thumbnail', 'reference'];

export const POST: RequestHandler = async ({ request }) => {
	const formData = await request.formData();
	const file = formData.get('file');

	if (!(file instanceof File)) {
		return json({ status: 'error', error: 'No file uploaded' }, { status: 400 });
	}

	const askedPurpose = formData.get('purpose');
	const purpose = PURPOSES.find((p) => p === askedPurpose) ?? 'reveal';

	let result: Awaited<ReturnType<typeof uploadImage>>;
	try {
		result = await uploadImage(file);
	} catch (e) {
		return json({ status: 'error', error: (e as Error).message }, { status: 400 });
	}

	// A logged-in user's upload goes into their library at once. Guests have no library:
	// their files get a media row when the game is saved. A failure here must not fail the
	// upload: saving the game links the file anyway.
	const { userId } = extractAuth(request);
	let mediaId: string | null = null;
	if (userId !== undefined) {
		try {
			mediaId = await mediaLogic.recordUpload(userId, { ...result, originalName: file.name }, purpose);
		} catch (e) {
			console.error('[api/upload-image] media row', e);
		}
	}

	return json(
		{
			status: 'success',
			key: result.key,
			url: result.url,
			mediaId,
			width: result.width,
			height: result.height
		},
		{ status: 201 }
	);
};
