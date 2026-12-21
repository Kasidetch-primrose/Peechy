<script lang="ts">
	let {
		url,
		alt = '',
		compact = false,
		isGif = false,
		class: className = ''
	}: {
		url: string;
		alt?: string;
		compact?: boolean;
		isGif?: boolean;
		class?: string;
	} = $props();
</script>

<div
	class="relative overflow-hidden rounded-xl bg-primary-50/50 {compact ? 'max-h-40' : 'max-h-[26rem]'} {className}"
>
	<img
		src={url}
		{alt}
		loading="lazy"
		decoding="async"
		class="mx-auto h-full w-full object-contain {compact ? 'max-h-40' : 'max-h-[26rem]'}"
	/>
	{#if isGif}
		<span
			class="pointer-events-none absolute bottom-1.5 left-1.5 rounded bg-black/55 px-1.5 py-0.5 text-[10px] font-semibold text-white"
		>
			GIF
		</span>
	{/if}
</div>
