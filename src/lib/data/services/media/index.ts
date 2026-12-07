import { authFetch } from '$lib/data/stores/authUser';
import type { IMediaItem, IMediaListResponse } from '$lib/data/interface/media';

export default class MediaService {
	/** The logged-in user's picture library, newest first. */
	static async list(page = 1, limit = 40): Promise<IMediaListResponse> {
		const res = await authFetch(`/api/media?page=${page}&limit=${limit}`);
		return res.json();
	}

	/**
	 * Uploads a picture straight into the library (the same endpoint the game builder uses)
	 * and returns it as a library item, ready to show and pick.
	 */
	static async upload(file: File, purpose: 'reveal' | 'game-thumbnail' = 'reveal'): Promise<IMediaItem> {
		const fd = new FormData();
		fd.append('file', file);
		fd.append('purpose', purpose);
		const res = await authFetch('/api/upload-image', { method: 'POST', body: fd });
		const data: {
			status: string;
			url?: string;
			mediaId?: string | null;
			width?: number | null;
			height?: number | null;
			error?: string;
		} = await res.json();
		if (data.status !== 'success' || !data.url) throw new Error(data.error ?? 'อัปโหลดไม่สำเร็จ');
		if (!data.mediaId) throw new Error('บันทึกรูปลงคลังไม่สำเร็จ');
		return {
			id: data.mediaId,
			url: data.url,
			posterUrl: null,
			kind: 'image',
			purpose,
			originalName: file.name,
			width: data.width ?? null,
			height: data.height ?? null,
			createdAt: new Date().toISOString(),
			usedInRounds: 0,
			usedAsCover: 0
		};
	}
}
