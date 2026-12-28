<script lang="ts">
	let {
		url,
		alt = '',
		compact = false,
		isGif = false,
		framed = false,
		class: className = ''
	}: {
		url: string;
		alt?: string;
		compact?: boolean;
		isGif?: boolean;
		/** Fill the parent's height, keeping the picture's ratio (no cropping). */
		framed?: boolean;
		class?: string;
	} = $props();
</script>

<div class="relative flex justify-center overflow-hidden rounded-xl {framed
		? 'h-full bg-white/70'
		: 'bg-primary-50/50'} {className}">
	<img
		src={url}
		{alt}
		loading="lazy"
		decoding="async"
		class="block object-contain {framed
			? 'h-full w-full'
			: compact
				? 'h-auto max-h-40 max-w-full'
				: 'h-auto max-h-[26rem] max-w-full'}"
	/>
	{#if isGif}
		<span
			class="pointer-events-none absolute bottom-1.5 left-1.5 rounded bg-black/55 px-1.5 py-0.5 text-[10px] font-semibold text-white"
		>
			GIF
		</span>
	{/if}
</div>
