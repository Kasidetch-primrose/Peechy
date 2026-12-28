<script lang="ts">
	import { onDestroy } from 'svelte';
	import { claimNowPlaying, releaseNowPlaying } from '$lib/data/stores/nowPlaying';
	import {
		parseYoutubeId,
		youtubeEmbedUrl,
		youtubeThumbnailUrl,
		youtubeWatchUrl
	} from '$lib/utils/youtube';

	let {
		url,
		externalId = null,
		posterUrl = null,
		title = null,
		compact = false,
		framed = false,
		class: className = ''
	}: {
		url: string;
		externalId?: string | null;
		posterUrl?: string | null;
		title?: string | null;
		compact?: boolean;
		/** No taller than --option-media-h, with the YouTube link beside the video. */
		framed?: boolean;
		class?: string;
	} = $props();

	const uid = $props.id();
	let playing = $state(false);

	const videoId = $derived(externalId ?? parseYoutubeId(url));
	const thumb = $derived(posterUrl ?? (videoId ? youtubeThumbnailUrl(videoId) : null));
	const watchHref = $derived(videoId ? youtubeWatchUrl(videoId) : url);

	function startPlay(e: MouseEvent) {
		e.stopPropagation();
		if (!videoId) return;
		claimNowPlaying(uid, () => {
			playing = false;
		});
		playing = true;
	}

	onDestroy(() => {
		releaseNowPlaying(uid);
	});
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
	class="relative flex flex-col gap-1.5 {className}"
	onclick={(e) => e.stopPropagation()}
	onpointerdown={(e) => e.stopPropagation()}
>
	<div
		class="relative z-10 mx-auto aspect-video w-full overflow-hidden rounded-xl bg-gray-900 shadow-sm {framed
			? 'max-w-[min(calc(var(--option-media-h)*16/9),calc(100%-4rem))]'
			: compact
				? 'max-w-[32rem]'
				: 'max-w-[56rem]'}"
	>
		{#if playing && videoId}
			<iframe
				src={`${youtubeEmbedUrl(videoId)}?autoplay=1&rel=0`}
				title={title ?? 'YouTube video'}
				class="h-full w-full border-0"
				allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
				allowfullscreen
				loading="lazy"
			></iframe>
		{:else if thumb && videoId}
			<button
				type="button"
				onclick={startPlay}
				class="group relative block h-full w-full cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-400"
				aria-label={`เล่นวิดีโอ ${title ?? 'YouTube'}`}
			>
				<img
					src={thumb}
					alt={title ?? 'YouTube thumbnail'}
					loading="lazy"
					class="h-full w-full object-cover transition duration-200 group-hover:scale-[1.03] group-hover:brightness-90"
				/>
				<span class="absolute inset-0 flex items-center justify-center bg-black/20 transition group-hover:bg-black/30">
					<span
						class="flex items-center justify-center rounded-2xl bg-[#FF0000] text-white shadow-lg transition group-hover:scale-110 {compact
							? 'h-9 w-12'
							: 'h-12 w-16'}"
					>
						<svg viewBox="0 0 24 24" class={compact ? 'h-5 w-5' : 'h-7 w-7'} fill="currentColor" aria-hidden="true">
							<path d="M8 5v14l11-7z" />
						</svg>
					</span>
				</span>
				{#if title}
					<span
						class="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/75 to-transparent px-3 pt-6 pb-2 text-left text-xs font-medium text-white"
					>
						{title}
					</span>
				{/if}
			</button>
		{:else}
			<div class="flex h-full w-full flex-col items-center justify-center gap-2 p-4 text-center text-white/80">
				<span class="text-xs">ไม่สามารถโหลดตัวอย่างวิดีโอได้</span>
			</div>
		{/if}
	</div>

	<div class={framed ? 'absolute right-0 bottom-0 z-10' : 'flex items-center justify-end px-0.5'}>
		<a
			href={watchHref}
			target="_blank"
			rel="noopener noreferrer"
			aria-label="เปิดบน YouTube"
			title="เปิดบน YouTube"
			class="inline-flex items-center gap-1 text-[11px] font-medium text-gray-500 transition-colors hover:text-primary-600"
		>
			{#if !framed}เปิดบน YouTube{/if}
			<svg viewBox="0 0 24 24" class="h-3 w-3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
				<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
				<polyline points="15 3 21 3 21 9" />
				<line x1="10" y1="14" x2="21" y2="3" />
			</svg>
		</a>
	</div>
</div>
