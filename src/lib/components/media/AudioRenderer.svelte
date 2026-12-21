<script lang="ts">
	import { onDestroy } from 'svelte';
	import { claimNowPlaying, releaseNowPlaying } from '$lib/data/stores/nowPlaying';
	import { formatDuration } from '$lib/utils/media';

	let {
		url,
		label = null,
		durationMs = null,
		compact = false,
		class: className = ''
	}: {
		url: string;
		label?: string | null;
		durationMs?: number | null;
		compact?: boolean;
		class?: string;
	} = $props();

	const uid = $props.id();
	let audioEl = $state<HTMLAudioElement | null>(null);
	let failed = $state(false);

	function handlePlay() {
		claimNowPlaying(uid, () => {
			if (audioEl && !audioEl.paused) audioEl.pause();
		});
	}

	function handleStop() {
		releaseNowPlaying(uid);
	}

	onDestroy(() => {
		releaseNowPlaying(uid);
	});
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
	class="flex flex-col gap-1.5 rounded-xl border border-primary-100 bg-primary-50/60 {compact
		? 'p-2'
		: 'p-3'} {className}"
	onclick={(e) => e.stopPropagation()}
	onpointerdown={(e) => e.stopPropagation()}
>
	{#if label || durationMs}
		<div class="flex items-center justify-between gap-2 px-0.5 text-xs text-gray-600">
			<span class="flex min-w-0 items-center gap-1.5 truncate font-medium">
				<svg
					viewBox="0 0 24 24"
					class="h-3.5 w-3.5 shrink-0 text-primary-500"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					stroke-linejoin="round"
					aria-hidden="true"
				>
					<path d="M9 18V5l12-2v13" />
					<circle cx="6" cy="18" r="3" />
					<circle cx="18" cy="16" r="3" />
				</svg>
				<span class="truncate">{label ?? 'ไฟล์เสียง'}</span>
			</span>
			{#if durationMs}
				<span class="shrink-0 text-[11px] text-gray-400">{formatDuration(durationMs)}</span>
			{/if}
		</div>
	{/if}

	{#if failed}
		<p class="px-1 py-1 text-xs text-red-500">ไม่สามารถเล่นไฟล์เสียงนี้ได้</p>
	{:else}
		<audio
			bind:this={audioEl}
			src={url}
			controls
			preload="metadata"
			class="w-full {compact ? 'h-8' : 'h-10'}"
			onplay={handlePlay}
			onpause={handleStop}
			onended={handleStop}
			onerror={() => (failed = true)}
		></audio>
	{/if}
</div>
