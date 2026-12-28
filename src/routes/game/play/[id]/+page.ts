import { redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';

/** Old URL, kept so shared links and bookmarks still work. */
export const load: PageLoad = ({ params, url }) => {
	redirect(307, `/game/play/reveal/${encodeURIComponent(params.id)}${url.search}`);
};
