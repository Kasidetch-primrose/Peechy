import { authFetch } from '$lib/data/stores/authUser';
import type {
	IMediaItem,
	IMediaListResponse,
	IUploadedMedia,
	LibraryKind,
	MediaPurpose
} from '$lib/data/interface/media';

/** Longest sound file accepted (same limit as the server). */
export const MAX_AUDIO_MS = 2 * 60 * 1000;
export const MAX_AUDIO_BYTES = 10 * 1024 * 1024;

/**
 * How long a sound file plays, read by the browser from the file's metadata.
 * Null when the browser cannot tell (it cannot play the format, or the file reports no length,
 * as some MediaRecorder recordings do).
 */
export function measureAudioDuration(file: Blob): Promise<number | null> {
	return new Promise((resolve) => {
		const src = URL.createObjectURL(file);
		const audio = new Audio();
		const done = (ms: number | null) => {
			URL.revokeObjectURL(src);
			audio.removeAttribute('src');
			resolve(ms);
		};
		const timer = setTimeout(() => done(null), 5000);
		audio.preload = 'metadata';
		audio.onloadedmetadata = () => {
			clearTimeout(timer);
			done(Number.isFinite(audio.duration) && audio.duration > 0 ? Math.round(audio.duration * 1000) : null);
		};
		audio.onerror = () => {
			clearTimeout(timer);
			done(null);
		};
		audio.src = src;
	});
}

export default class MediaService {
	/**
	 * The logged-in user's library, newest first. `kinds` picks what is listed
	 * (default on the server: pictures — image and gif); `q` searches names.
	 */
	static async list(
		page = 1,
		limit = 40,
		opts: { kinds?: LibraryKind[] | 'all'; q?: string } = {}
	): Promise<IMediaListResponse> {
		const params = new URLSearchParams({ page: String(page), limit: String(limit) });
		if (opts.kinds) params.set('kind', opts.kinds === 'all' ? 'all' : opts.kinds.join(','));
		if (opts.q?.trim()) params.set('q', opts.q.trim());
		const res = await authFetch(`/api/media?${params}`);
		return res.json();
	}

	/** Takes an item out of the logged-in user's library; games using it keep it. */
	static async remove(id: string): Promise<void> {
		const res = await authFetch(`/api/media/${encodeURIComponent(id)}`, { method: 'DELETE' });
		const data: { status: string; error?: string } = await res.json();
		if (data.status !== 'success') throw new Error(data.error ?? 'ลบสื่อไม่สำเร็จ');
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
			kind: file.type === 'image/gif' ? 'gif' : 'image',
			purpose,
			mime: file.type || null,
			originalName: file.name,
			width: data.width ?? null,
			height: data.height ?? null,
			sizeBytes: file.size,
			durationMs: null,
			externalId: null,
			createdAt: new Date().toISOString(),
			usedInRounds: 0,
			usedAsCover: 0
		};
	}

	/**
	 * Uploads a picture or a sound file (POST /api/upload-media). A sound file's length is
	 * measured here first and refused when longer than 2 minutes. Works for guests too
	 * (mediaId is then null: keep the URL and save it with the game).
	 */
	static async uploadMedia(
		file: File,
		opts: { purpose?: MediaPurpose; durationMs?: number | null } = {}
	): Promise<IUploadedMedia> {
		let durationMs = opts.durationMs ?? null;
		if (durationMs === null && file.type.startsWith('audio/')) {
			if (file.size > MAX_AUDIO_BYTES) throw new Error('ไฟล์เสียงใหญ่เกินไป (สูงสุด 10 MB)');
			durationMs = await measureAudioDuration(file);
		}
		if (durationMs !== null && durationMs > MAX_AUDIO_MS) throw new Error('ไฟล์เสียงยาวเกิน 2 นาที');

		const fd = new FormData();
		fd.append('file', file);
		fd.append('purpose', opts.purpose ?? 'quiz');
		if (durationMs !== null) fd.append('durationMs', String(durationMs));
		const res = await authFetch('/api/upload-media', { method: 'POST', body: fd });
		const data: { status: string; error?: string } & Partial<IUploadedMedia> = await res.json();
		if (data.status !== 'success' || !data.url || !data.kind) throw new Error(data.error ?? 'อัปโหลดไม่สำเร็จ');
		return {
			url: data.url,
			mediaId: data.mediaId ?? null,
			kind: data.kind,
			mime: data.mime ?? file.type,
			sizeBytes: data.sizeBytes ?? file.size,
			durationMs: data.durationMs ?? null,
			width: data.width ?? null,
			height: data.height ?? null
		};
	}

	/**
	 * Adds a YouTube video to the logged-in user's library. `embeddable` is false when the
	 * video's owner blocks playing it on other sites (null: unknown).
	 */
	static async addYoutube(
		url: string,
		purpose: 'quiz' | 'reveal' = 'quiz'
	): Promise<{ item: IMediaItem; embeddable: boolean | null }> {
		const res = await authFetch('/api/media/youtube', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ url, purpose })
		});
		const data: { status: string; doc?: IMediaItem; embeddable?: boolean | null; error?: string } =
			await res.json();
		if (data.status !== 'success' || !data.doc) throw new Error(data.error ?? 'เพิ่มคลิป YouTube ไม่สำเร็จ');
		return { item: data.doc, embeddable: data.embeddable ?? null };
	}
}
