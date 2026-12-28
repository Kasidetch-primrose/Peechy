<script lang="ts">
	import type { MediaKind } from '$lib/data/interface/media';
	import ImageRenderer from './ImageRenderer.svelte';
	import AudioRenderer from './AudioRenderer.svelte';
	import YouTubeRenderer from './YouTubeRenderer.svelte';

	export interface RenderableMedia {
		kind: MediaKind;
		url: string;
		posterUrl?: string | null;
		originalName?: string | null;
		durationMs?: number | null;
		externalId?: string | null;
	}

	let {
		media,
		compact = false,
		framed = false,
		hideName = false,
		alt = '',
		class: className = ''
	}: {
		media: RenderableMedia;
		compact?: boolean;
		/**
		 * Fit inside a fixed-height frame. The parent sets the height and the
		 * --option-media-h CSS variable to the same value.
		 */
		framed?: boolean;
		/** Don't show a sound's file name (it can give the answer away in a game). */
		hideName?: boolean;
		alt?: string;
		class?: string;
	} = $props();
</script>

{#if media.kind === 'audio'}
	<AudioRenderer
		url={media.url}
		label={media.originalName ?? null}
		{hideName}
		durationMs={media.durationMs ?? null}
		{compact}
		{framed}
		class={className}
	/>
{:else if media.kind === 'youtube'}
	<YouTubeRenderer
		url={media.url}
		externalId={media.externalId ?? null}
		posterUrl={media.posterUrl ?? null}
		title={media.originalName ?? null}
		{compact}
		{framed}
		class={className}
	/>
{:else}
	<ImageRenderer
		url={media.url}
		alt={alt || media.originalName || ''}
		isGif={media.kind === 'gif'}
		{compact}
		{framed}
		class={className}
	/>
{/if}
