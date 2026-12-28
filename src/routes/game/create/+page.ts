import { redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';

/** Old builder URLs (?type=reveal, ?type=quiz, ?id=N) now have their own paths. */
export const load: PageLoad = ({ url }) => {
	const id = url.searchParams.get('id');
	const type = url.searchParams.get('type');
	if (type === 'quiz') redirect(307, `/game/create/quiz${id ? `?id=${encodeURIComponent(id)}` : ''}`);
	if (type === 'reveal' || id) {
		redirect(307, `/game/create/reveal${id ? `?id=${encodeURIComponent(id)}` : ''}`);
	}
};
