export type MediaKind = 'image' | 'gif' | 'video' | 'youtube';
export type MediaPurpose = 'reveal' | 'game-thumbnail' | 'avatar' | 'artwork' | 'reference';

/** One picture in the user's library (GET /api/media). */
export interface IMediaItem {
	id: string;
	url: string;
	posterUrl: string | null; // smaller preview, when one exists
	kind: MediaKind;
	purpose: MediaPurpose;
	originalName: string | null;
	width: number | null; // pixel size, when known (recorded at upload)
	height: number | null;
	createdAt: string;
	usedInRounds: number; // active rounds (pictures) in games that use it
	usedAsCover: number; // games that use it as their cover
}

export interface IMediaListResponse {
	status: 'success' | 'error';
	docs: IMediaItem[];
	total: number;
	pages: number;
	page: number;
	error?: string;
}
