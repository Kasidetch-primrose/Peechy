<script lang="ts">
	import { onDestroy } from 'svelte';
	import { claimNowPlaying, releaseNowPlaying } from '$lib/data/stores/nowPlaying';
	import { formatDuration } from '$lib/utils/media';

	let {
		url,
		label = null,
		durationMs = null,
		compact = false,
		framed = false,
		hideName = false,
		class: className = ''
	}: {
		url: string;
		label?: string | null;
		durationMs?: number | null;
		compact?: boolean;
		/** Fill the parent's height, with the player stacked in the middle. */
		framed?: boolean;
		hideName?: boolean;
		class?: string;
	} = $props();

	/** Bar heights (%) of the decorative waveform. */
	const BARS = [
		35, 60, 45, 80, 55, 95, 70, 40, 65, 100, 75, 50, 85, 60, 35, 70, 90, 55, 45, 75, 40, 65, 50, 30
	];

	const uid = $props.id();
	let audioEl = $state<HTMLAudioElement | null>(null);
	let failed = $state(false);
	let playing = $state(false);
	let currentSec = $state(0);
	let loadedSec = $state(0);

	// Some recordings report no length (Infinity): fall back to the one measured at upload.
	const totalSec = $derived(loadedSec || (durationMs ?? 0) / 1000);
	const progress = $derived(totalSec ? Math.min(1, currentSec / totalSec) : 0);

	function toggle() {
		if (!audioEl) return;
		if (audioEl.paused) audioEl.play().catch(() => (playing = false));
		else audioEl.pause();
	}

	function handlePlay() {
		playing = true;
		claimNowPlaying(uid, () => {
			if (audioEl && !audioEl.paused) audioEl.pause();
		});
	}

	function handleStop() {
		playing = false;
		releaseNowPlaying(uid);
	}

	function readDuration() {
		const d = audioEl?.duration ?? 0;
		loadedSec = Number.isFinite(d) ? d : 0;
	}

	function seek(e: Event) {
		const value = Number((e.currentTarget as HTMLInputElement).value);
		currentSec = value;
		if (audioEl) audioEl.currentTime = value;
	}

	onDestroy(() => {
		releaseNowPlaying(uid);
	});
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
	class="flex rounded-2xl border border-primary-200/70 bg-linear-to-br from-primary-50 to-white shadow-sm {framed
		? 'h-full flex-col items-center justify-center gap-3 p-4'
		: compact
			? 'items-center gap-2.5 p-2'
			: 'items-center gap-3 p-3'} {className}"
	onclick={(e) => e.stopPropagation()}
	onpointerdown={(e) => e.stopPropagation()}
>
	{#if failed}
		<p class="px-1 py-1 text-xs text-red-500">ไม่สามารถเล่นไฟล์เสียงนี้ได้</p>
	{:else}
		<button
			type="button"
			onclick={toggle}
			aria-label={playing ? 'หยุดเสียง' : 'เล่นเสียง'}
			class="flex shrink-0 cursor-pointer items-center justify-center rounded-full bg-primary-500 text-white shadow-[0_4px_0_var(--color-primary-600)] transition hover:bg-primary-400 focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:outline-none active:translate-y-[2px] active:shadow-[0_2px_0_var(--color-primary-600)] {framed
				? 'h-16 w-16'
				: compact
					? 'h-9 w-9'
					: 'h-11 w-11'}"
		>
			<svg
				viewBox="0 0 24 24"
				class={framed ? 'h-7 w-7' : 'h-4 w-4'}
				fill="currentColor"
				aria-hidden="true"
			>
				{#if playing}
					<rect x="6" y="5" width="4" height="14" rx="1.5" />
					<rect x="14" y="5" width="4" height="14" rx="1.5" />
				{:else}
					<path d="M8 5v14l11-7z" />
				{/if}
			</svg>
		</button>

		<div class="flex min-w-0 flex-col gap-1 {framed ? 'w-full max-w-[18rem]' : 'flex-1'}">
			<!-- Waveform: an invisible range input on top of it does the seeking -->
			<div
				class="relative flex items-center justify-between gap-[2px] rounded-md focus-within:ring-2 focus-within:ring-focus {compact &&
				!framed
					? 'h-6'
					: 'h-9'}"
			>
				{#each [...BARS, ...BARS] as height, i (i)}
					<span
						class="max-w-1.5 min-w-0 flex-1 rounded-full transition-colors {i / (BARS.length * 2) <
						progress
							? 'bg-primary-500'
							: 'bg-primary-200'}"
						style="height: {height}%"
					></span>
				{/each}
				<input
					type="range"
					min="0"
					max={totalSec || 1}
					step="0.01"
					value={currentSec}
					oninput={seek}
					aria-label="เลื่อนตำแหน่งเสียง"
					class="absolute inset-0 h-full w-full cursor-pointer opacity-0"
				/>
			</div>
			<div
				class="flex items-center gap-2 text-[11px] text-gray-400 {hideName
					? 'justify-center'
					: 'justify-between'}"
			>
				{#if !hideName}
					<span class="truncate font-medium text-gray-600">{label ?? 'ไฟล์เสียง'}</span>
				{/if}
				<span class="shrink-0 tabular-nums">
					{formatDuration(currentSec * 1000)} / {formatDuration(totalSec * 1000)}
				</span>
			</div>
		</div>

		<audio
			bind:this={audioEl}
			src={url}
			preload="metadata"
			class="hidden"
			onloadedmetadata={readDuration}
			ondurationchange={readDuration}
			ontimeupdate={() => (currentSec = audioEl?.currentTime ?? 0)}
			onplay={handlePlay}
			onpause={handleStop}
			onended={() => {
				handleStop();
				currentSec = 0;
			}}
			onerror={() => (failed = true)}
		></audio>
	{/if}
</div>
