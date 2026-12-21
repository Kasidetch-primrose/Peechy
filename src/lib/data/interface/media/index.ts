export type MediaKind = 'image' | 'gif' | 'audio' | 'video' | 'youtube';
export type MediaPurpose =
	| 'reveal'
	| 'game-thumbnail'
	| 'avatar'
	| 'artwork'
	| 'reference'
	| 'quiz';
/** Kinds the library (GET /api/media) can list. */
export type LibraryKind = 'image' | 'gif' | 'audio' | 'youtube';

/** One item in the user's media library (GET /api/media): a picture, a sound file or a YouTube video. */
export interface IMediaItem {
	id: string;
	url: string; // the file in R2, or the YouTube watch URL
	posterUrl: string | null; // smaller preview (a YouTube video's thumbnail), when one exists
	kind: MediaKind;
	purpose: MediaPurpose;
	mime: string | null;
	originalName: string | null; // file name, or the YouTube video's title
	width: number | null; // pixel size, when known (recorded at upload)
	height: number | null;
	sizeBytes: number | null;
	durationMs: number | null; // sound files: measured by the browser at upload
	externalId: string | null; // YouTube video id
	createdAt: string;
	usedInRounds: number; // active rounds (pictures) in games that use it
	usedAsCover: number; // games that use it as their cover
	usedInQuiz?: number; // active quiz questions/options that use it
}

export interface IMediaListResponse {
	status: 'success' | 'error';
	docs: IMediaItem[];
	total: number;
	pages: number;
	page: number;
	error?: string;
}

/** A file uploaded through POST /api/upload-media. mediaId is null for guests (no library). */
export interface IUploadedMedia {
	url: string;
	mediaId: string | null;
	kind: 'image' | 'gif' | 'audio';
	mime: string;
	sizeBytes: number;
	durationMs: number | null;
	width: number | null;
	height: number | null;
}
